import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Enumeration;
import java.util.zip.CRC32;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;

public final class PackApk {
    public static void main(String[] args) throws Exception {
        if (args.length < 4) {
            throw new IllegalArgumentException("Usage: PackApk <baseApk> <dexPath> <assetsDir> <outApk>");
        }
        Path baseApk = Path.of(args[0]);
        Path dexPath = Path.of(args[1]);
        Path assetsDir = Path.of(args[2]);
        Path outApk = Path.of(args[3]);

        try (ZipFile zf = new ZipFile(baseApk.toFile());
             ZipOutputStream zos = new ZipOutputStream(new FileOutputStream(outApk.toFile()))) {
            Enumeration<? extends ZipEntry> entries = zf.entries();
            while (entries.hasMoreElements()) {
                ZipEntry in = entries.nextElement();
                String normalized = in.getName().replace('\\', '/');
                if (normalized.equals("classes.dex") || normalized.startsWith("assets/")) {
                    continue;
                }
                byte[] data = zf.getInputStream(in).readAllBytes();
                writeEntry(zos, normalized, data, in.getMethod() == ZipEntry.STORED);
            }

            writeEntry(zos, "classes.dex", Files.readAllBytes(dexPath), false);

            Files.walk(assetsDir)
                .filter(Files::isRegularFile)
                .forEach(p -> {
                    String rel = assetsDir.relativize(p).toString().replace('\\', '/');
                    try {
                        writeEntry(zos, "assets/" + rel, Files.readAllBytes(p), false);
                    } catch (IOException e) {
                        throw new RuntimeException(e);
                    }
                });
        }
    }

    private static void writeEntry(ZipOutputStream zos, String name, byte[] data, boolean stored) throws IOException {
        ZipEntry entry = new ZipEntry(name);
        if (stored) {
            entry.setMethod(ZipEntry.STORED);
            entry.setSize(data.length);
            entry.setCompressedSize(data.length);
            CRC32 crc = new CRC32();
            crc.update(data);
            entry.setCrc(crc.getValue());
        } else {
            entry.setMethod(ZipEntry.DEFLATED);
        }
        zos.putNextEntry(entry);
        zos.write(data);
        zos.closeEntry();
    }
}
