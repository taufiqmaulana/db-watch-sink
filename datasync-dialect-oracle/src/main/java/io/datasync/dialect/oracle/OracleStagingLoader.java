package io.datasync.dialect.oracle;

import io.datasync.api.ObjectRef;
import io.datasync.jdbc.BulkLoader;
import io.datasync.jdbc.SqlDialect;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.Collections;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * Stages rows in a global temporary table with an array-bound INSERT. Oracle has no per-transaction
 * temp tables and its DDL commits, so the table is created once by {@link #prepare} and only filled
 * here; ON COMMIT DELETE ROWS empties it after each batch.
 */
final class OracleStagingLoader implements BulkLoader {

    private static final int NAME_EXISTS = 955;
    private static final int NO_SUCH_TABLE = 942;
    /** ORA-14452: a temporary table in use by another session cannot be dropped. */
    private static final int IN_USE = 14452;
    static final String PREFIX = "$DS_STG_";
    /** The name before the $ prefix; such tables are dropped when the sink starts. */
    private static final String LEGACY_PREFIX = "DS_STG_";

    private final SqlDialect dialect;

    OracleStagingLoader(SqlDialect dialect) {
        this.dialect = dialect;
    }

    /**
     * Creates the staging table, or rebuilds it when its columns no longer match the target's (a target altered or
     * dropped and recreated after a failure), so a fixed target is not refused by a staging table copied from the old one.
     */
    @Override
    public void prepare(Connection c, ObjectRef target, List<String> columns) throws SQLException {
        String name = stagingName(target, columns);
        dropLegacy(c, LEGACY_PREFIX + name.substring(PREFIX.length()));
        Map<String, String> staged = stagingColumns(c, name);
        if (!staged.isEmpty()) {
            Map<String, String> wanted = targetColumns(c, target);
            wanted.keySet().retainAll(columns);
            if (staged.equals(wanted)) return;
            dropIfExists(c, name);
        }
        try (Statement st = c.createStatement()) {
            st.execute("CREATE GLOBAL TEMPORARY TABLE " + dialect.quote(name) + " ON COMMIT DELETE ROWS AS SELECT "
                + columnList(columns) + " FROM " + dialect.qualify(target) + " WHERE 1 = 0");
        } catch (SQLException e) {
            if (e.getErrorCode() != NAME_EXISTS) throw e;   // created concurrently by another sink
        }
    }

    @Override
    public String stage(Connection c, ObjectRef target, List<String> columns, List<List<Object>> rows) throws SQLException {
        String staging = dialect.quote(stagingName(target, columns));
        try (Statement st = c.createStatement()) {
            // upserts and deletes share the table when their columns are the same
            st.executeUpdate("DELETE FROM " + staging);
        }
        String insert = "INSERT INTO " + staging + " (" + columnList(columns) + ") VALUES ("
            + String.join(", ", Collections.nCopies(columns.size(), "?")) + ")";
        try (PreparedStatement ps = c.prepareStatement(insert)) {
            for (List<Object> row : rows) {
                for (int i = 0; i < row.size(); i++) ps.setObject(i + 1, bindValue(row.get(i)));
                ps.addBatch();
            }
            ps.executeBatch();
        }
        return staging;
    }

    /** Booleans as 'Y'/'N' (CHAR(1)); UUIDs as text, which the driver cannot bind directly. */
    static Object bindValue(Object v) {
        return switch (v) {
            case Boolean b -> b ? "Y" : "N";
            case UUID u -> u.toString();
            case null, default -> v;
        };
    }

    /** Each column's type, size, precision, scale and nullability, as the CREATE ... AS SELECT copies them. */
    private static final String COLUMNS = "SELECT column_name, data_type || '|' || data_length || '|' || data_precision || '|'"
        + " || data_scale || '|' || char_length || '|' || char_used || '|' || nullable FROM ";

    private static Map<String, String> stagingColumns(Connection c, String name) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(COLUMNS + "user_tab_columns WHERE table_name = ?")) {
            ps.setString(1, name);
            return signatures(ps);
        }
    }

    private static Map<String, String> targetColumns(Connection c, ObjectRef target) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(COLUMNS
            + "all_tab_columns WHERE owner = NVL(?, SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')) AND table_name = ?")) {
            ps.setString(1, target.schema());
            ps.setString(2, target.name());
            return signatures(ps);
        }
    }

    private static Map<String, String> signatures(PreparedStatement ps) throws SQLException {
        Map<String, String> out = new HashMap<>();
        try (ResultSet rs = ps.executeQuery()) {
            while (rs.next()) out.put(rs.getString(1), rs.getString(2));
        }
        return out;
    }

    /** Drops this sink's staging table from before the $ prefix: only a temporary table, and not while another session uses it. */
    private void dropLegacy(Connection c, String name) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("SELECT COUNT(*) FROM user_tables WHERE table_name = ? AND temporary = 'Y'")) {
            ps.setString(1, name);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next() || rs.getInt(1) == 0) return;
            }
        }
        try {
            dropIfExists(c, name);
        } catch (SQLException e) {
            if (e.getErrorCode() != IN_USE) throw e;
        }
    }

    private void dropIfExists(Connection c, String name) throws SQLException {
        try (Statement st = c.createStatement()) {
            st.execute("DROP TABLE " + dialect.quote(name));
        } catch (SQLException e) {
            if (e.getErrorCode() != NO_SUCH_TABLE) throw e;
        }
    }

    /**
     * $DS_STG_ plus a hash of target and columns: stable across restarts and within 30 characters (11g limit). The
     * leading $ cannot start an unquoted name, so it never clashes with an ordinary table.
     */
    static String stagingName(ObjectRef target, List<String> columns) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                .digest((target + "|" + String.join(",", columns)).getBytes(StandardCharsets.UTF_8));
            return PREFIX + HexFormat.of().withUpperCase().formatHex(digest, 0, 6);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private String columnList(List<String> columns) {
        return columns.stream().map(dialect::quote).collect(Collectors.joining(", "));
    }
}
