package cn.sunmanxu.moviesmx.phone;

import java.io.BufferedOutputStream;
import java.io.ByteArrayInputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.zip.InflaterInputStream;

/**
 * SMXDIF01 增量补丁应用器。
 *
 * 补丁由 scripts/make-delta.py 生成：内容来自 bsdiff4 的字节级差分，只是把
 * bzip2 压的三块流换成了 Android 标准库自带的 zlib（Inflater），所以不需要
 * 额外依赖。输出的是与发布包逐字节一致的新 APK，保留原有 v2/v3 签名。
 */
final class DeltaPatch {

    private static final String MAGIC = "SMXDIF01";
    private static final int HEADER_SIZE = 8 + 8 * 8; // magic + 8 个 uint64
    private static final int BUF = 64 * 1024;
    private static final long MAX_FILE = 512L * 1024 * 1024;

    private DeltaPatch() {}

    static void apply(File oldApk, File patchFile, File outApk) throws IOException {
        if (!oldApk.isFile()) throw new IOException("找不到已安装的安装包");
        if (!patchFile.isFile()) throw new IOException("找不到增量补丁");

        long oldLen = oldApk.length();
        long patchLen = patchFile.length();
        if (patchLen < HEADER_SIZE) throw new IOException("增量补丁不完整");

        byte[] head = new byte[HEADER_SIZE];
        try (FileInputStream fis = new FileInputStream(patchFile)) {
            readFully(fis, head, HEADER_SIZE);
        }
        if (!MAGIC.equals(new String(head, 0, 8, StandardCharsets.US_ASCII))) {
            throw new IOException("增量补丁格式不对");
        }

        long oldSize = u64(head, 8);
        long newSize = u64(head, 16);
        long ctrlRawSize = u64(head, 24);
        long diffRawSize = u64(head, 32);
        long extraRawSize = u64(head, 40);
        long ctrlCompSize = u64(head, 48);
        long diffCompSize = u64(head, 56);
        long extraCompSize = u64(head, 64);

        if (oldSize != oldLen) throw new IOException("当前安装包和补丁版本不匹配");
        if (newSize <= 0 || newSize > MAX_FILE) throw new IOException("新安装包大小异常");
        if (ctrlRawSize > MAX_FILE || diffRawSize > MAX_FILE || extraRawSize > MAX_FILE) {
            throw new IOException("增量补丁头异常");
        }
        if (ctrlCompSize < 0 || diffCompSize < 0 || extraCompSize < 0
                || ctrlCompSize > MAX_FILE || diffCompSize > MAX_FILE || extraCompSize > MAX_FILE) {
            throw new IOException("增量补丁长度异常");
        }
        if (patchLen != HEADER_SIZE + ctrlCompSize + diffCompSize + extraCompSize) {
            throw new IOException("增量补丁长度不匹配");
        }

        byte[] ctrlComp = new byte[(int) ctrlCompSize];
        byte[] diffComp = new byte[(int) diffCompSize];
        byte[] extraComp = new byte[(int) extraCompSize];
        try (FileInputStream fis = new FileInputStream(patchFile)) {
            skipFully(fis, HEADER_SIZE);
            readFully(fis, ctrlComp, ctrlComp.length);
            readFully(fis, diffComp, diffComp.length);
            readFully(fis, extraComp, extraComp.length);
        }

        File parent = outApk.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        if (outApk.exists()) outApk.delete();

        try (InflaterInputStream ctrlIn = new InflaterInputStream(new ByteArrayInputStream(ctrlComp));
             InflaterInputStream diffIn = new InflaterInputStream(new ByteArrayInputStream(diffComp));
             InflaterInputStream extraIn = new InflaterInputStream(new ByteArrayInputStream(extraComp));
             RandomAccessFile oldRaf = new RandomAccessFile(oldApk, "r");
             BufferedOutputStream out = new BufferedOutputStream(new FileOutputStream(outApk), 256 * 1024)) {

            byte[] cbuf = new byte[24];
            byte[] oldBuf = new byte[BUF];
            byte[] diffBuf = new byte[BUF];
            byte[] extraBuf = new byte[BUF];
            byte[] outBuf = new byte[BUF];

            long oldPos = 0;
            long newPos = 0;
            long ctrlRead = 0;
            long diffRead = 0;
            long extraRead = 0;

            while (newPos < newSize) {
                readFully(ctrlIn, cbuf, 24);
                ctrlRead += 24;
                long x = offtin(cbuf, 0);
                long y = offtin(cbuf, 8);
                long z = offtin(cbuf, 16);
                if (x < 0 || y < 0) throw new IOException("增量补丁控制块异常");
                if (x > newSize - newPos || y > newSize - newPos - x) {
                    throw new IOException("增量补丁超出目标大小");
                }

                long rem = x;
                while (rem > 0) {
                    int n = (int) Math.min(rem, BUF);
                    readFully(diffIn, diffBuf, n);
                    diffRead += n;
                    readOld(oldRaf, oldLen, oldPos, oldBuf, n);
                    for (int i = 0; i < n; i++) {
                        outBuf[i] = (byte) ((diffBuf[i] + oldBuf[i]) & 0xff);
                    }
                    out.write(outBuf, 0, n);
                    oldPos += n;
                    newPos += n;
                    rem -= n;
                }

                rem = y;
                while (rem > 0) {
                    int n = (int) Math.min(rem, BUF);
                    readFully(extraIn, extraBuf, n);
                    extraRead += n;
                    out.write(extraBuf, 0, n);
                    newPos += n;
                    rem -= n;
                }
                oldPos += z;
            }
            out.flush();

            if (ctrlRead != ctrlRawSize || diffRead != diffRawSize || extraRead != extraRawSize) {
                throw new IOException("增量补丁数据长度不一致");
            }
            if (outApk.length() != newSize) throw new IOException("合成后的安装包大小不对");
        } catch (Throwable t) {
            if (outApk.exists()) outApk.delete();
            if (t instanceof IOException) throw (IOException) t;
            throw new IOException(t.getMessage() == null ? "合成安装包失败" : t.getMessage(), t);
        }
    }

    private static void readOld(RandomAccessFile raf, long oldSize, long pos, byte[] buf, int len)
            throws IOException {
        Arrays.fill(buf, 0, len, (byte) 0);
        if (pos < 0 || pos >= oldSize) return;
        long avail = Math.min(len, oldSize - pos);
        if (avail <= 0) return;
        raf.seek(pos);
        raf.readFully(buf, 0, (int) avail);
    }

    /** bsdiff 的 offtin 编码：小端 64 位，最高位（最后一个字节 0x80）表示负数 */
    private static long offtin(byte[] b, int off) {
        long y = b[off + 7] & 0x7fL;
        for (int i = 6; i >= 0; i--) {
            y = (y << 8) | (b[off + i] & 0xffL);
        }
        return (b[off + 7] & 0x80) != 0 ? -y : y;
    }

    private static long u64(byte[] b, int off) {
        long v = 0;
        for (int i = 7; i >= 0; i--) {
            v = (v << 8) | (b[off + i] & 0xffL);
        }
        return v;
    }

    private static void readFully(InputStream in, byte[] b, int len) throws IOException {
        int off = 0;
        while (off < len) {
            int n = in.read(b, off, len - off);
            if (n < 0) throw new EOFException("增量补丁数据不完整");
            off += n;
        }
    }

    private static void skipFully(InputStream in, long len) throws IOException {
        long left = len;
        while (left > 0) {
            long n = in.skip(left);
            if (n <= 0) {
                if (in.read() < 0) throw new EOFException("增量补丁数据不完整");
                n = 1;
            }
            left -= n;
        }
    }
}