package com.ubt.companion.ws;

import android.util.Base64;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Socket;
import java.nio.charset.Charset;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Random;

/** Minimal RFC 6455 WebSocket peer (client + server handshake). */
public final class Ws {

    public interface Listener {
        void onText(String text);

        void onClose();
    }

    private static final Charset UTF8 = Charset.forName("UTF-8");
    private static final String GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final int MAX_PAYLOAD = 4 * 1024 * 1024;

    private Ws() {
    }

    public static final class Conn {
        private final Socket socket;
        private final InputStream in;
        private final OutputStream out;
        private final boolean maskOut;
        private final Object writeLock = new Object();
        private volatile boolean open = true;

        private Conn(Socket socket, boolean maskOut) throws IOException {
            this.socket = socket;
            this.in = socket.getInputStream();
            this.out = socket.getOutputStream();
            this.maskOut = maskOut;
        }

        public boolean isOpen() {
            return open;
        }

        /** Connect to a ws:// server. */
        public static Conn client(String host, int port, String path) throws IOException {
            Socket s = new Socket();
            s.connect(new java.net.InetSocketAddress(host, port), 5000);
            s.setSoTimeout(0);
            return handshake(s, host, port, path);
        }

        /** Connect to a wss:// server using the platform TLS stack. */
        public static Conn clientTls(String host, int port, String path) throws IOException {
            javax.net.ssl.SSLSocketFactory f = com.ubt.companion.Tls.factory();
            Socket s = f.createSocket();
            s.connect(new java.net.InetSocketAddress(host, port), 5000);
            s.setSoTimeout(0);
            return handshake(s, host, port, path);
        }

        private static Conn handshake(Socket s, String host, int port, String path) throws IOException {
            Conn c = new Conn(s, true);
            byte[] nonce = new byte[16];
            new Random().nextBytes(nonce);
            String key = Base64.encodeToString(nonce, Base64.NO_WRAP);
            String req = "GET " + (path == null ? "/" : path) + " HTTP/1.1\r\n"
                    + "Host: " + host + ":" + port + "\r\n"
                    + "Upgrade: websocket\r\n"
                    + "Connection: Upgrade\r\n"
                    + "Sec-WebSocket-Key: " + key + "\r\n"
                    + "Sec-WebSocket-Version: 13\r\n\r\n";
            c.out.write(req.getBytes(UTF8));
            c.out.flush();
            String head = c.readHttpHead();
            if (!head.startsWith("HTTP/1.1 101")) {
                s.close();
                throw new IOException("handshake failed: " + head.split("\r\n")[0]);
            }
            return c;
        }

        /** Complete the handshake on an accepted socket. */
        public static Conn server(Socket s) throws IOException {
            Conn c = new Conn(s, false);
            s.setSoTimeout(10000);
            String head = c.readHttpHead();
            String[] lines = head.split("\r\n");
            if (lines.length == 0 || !lines[0].startsWith("GET ")) {
                s.close();
                throw new IOException("bad request");
            }
            Map<String, String> headers = new HashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int idx = lines[i].indexOf(':');
                if (idx > 0) {
                    headers.put(lines[i].substring(0, idx).trim().toLowerCase(Locale.US),
                            lines[i].substring(idx + 1).trim());
                }
            }
            String key = headers.get("sec-websocket-key");
            if (key == null) {
                s.close();
                throw new IOException("missing Sec-WebSocket-Key");
            }
            String accept = acceptKey(key);
            String resp = "HTTP/1.1 101 Switching Protocols\r\n"
                    + "Upgrade: websocket\r\n"
                    + "Connection: Upgrade\r\n"
                    + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
            c.out.write(resp.getBytes(UTF8));
            c.out.flush();
            s.setSoTimeout(0);
            return c;
        }

        private static String acceptKey(String key) throws IOException {
            try {
                MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
                byte[] digest = sha1.digest((key + GUID).getBytes(UTF8));
                return Base64.encodeToString(digest, Base64.NO_WRAP);
            } catch (Exception e) {
                throw new IOException(e);
            }
        }

        private String readHttpHead() throws IOException {
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            int matched = 0;
            int b;
            while ((b = in.read()) != -1) {
                buf.write(b);
                if ((matched % 2 == 0 && b == '\r') || (matched % 2 == 1 && b == '\n')) {
                    matched++;
                    if (matched == 4) {
                        break;
                    }
                } else {
                    matched = (b == '\r') ? 1 : 0;
                }
                if (buf.size() > 16384) {
                    throw new IOException("header too large");
                }
            }
            if (b == -1) {
                throw new EOFException();
            }
            return new String(buf.toByteArray(), UTF8);
        }

        public void sendText(String text) throws IOException {
            sendFrame(0x1, text.getBytes(UTF8));
        }

        private void sendFrame(int opcode, byte[] payload) throws IOException {
            synchronized (writeLock) {
                if (!open) {
                    throw new IOException("closed");
                }
                ByteArrayOutputStream f = new ByteArrayOutputStream(payload.length + 14);
                f.write(0x80 | opcode);
                int maskBit = maskOut ? 0x80 : 0;
                int len = payload.length;
                if (len < 126) {
                    f.write(maskBit | len);
                } else if (len < 65536) {
                    f.write(maskBit | 126);
                    f.write((len >> 8) & 0xFF);
                    f.write(len & 0xFF);
                } else {
                    f.write(maskBit | 127);
                    for (int i = 7; i >= 0; i--) {
                        f.write((int) (((long) len >> (8 * i)) & 0xFF));
                    }
                }
                byte[] data = payload;
                if (maskOut) {
                    byte[] mask = new byte[4];
                    new Random().nextBytes(mask);
                    f.write(mask);
                    data = new byte[payload.length];
                    for (int i = 0; i < payload.length; i++) {
                        data[i] = (byte) (payload[i] ^ mask[i & 3]);
                    }
                }
                f.write(data);
                out.write(f.toByteArray());
                out.flush();
            }
        }

        /** Blocking read loop; call from a dedicated thread. */
        public void readLoop(Listener listener) {
            ByteArrayOutputStream fragments = new ByteArrayOutputStream();
            int fragmentOpcode = -1;
            try {
                while (open) {
                    int b0 = in.read();
                    if (b0 == -1) {
                        break;
                    }
                    boolean fin = (b0 & 0x80) != 0;
                    int opcode = b0 & 0x0F;
                    int b1 = in.read();
                    if (b1 == -1) {
                        break;
                    }
                    boolean masked = (b1 & 0x80) != 0;
                    long len = b1 & 0x7F;
                    if (len == 126) {
                        len = ((long) readByte() << 8) | readByte();
                    } else if (len == 127) {
                        len = 0;
                        for (int i = 0; i < 8; i++) {
                            len = (len << 8) | readByte();
                        }
                    }
                    if (len < 0 || len > MAX_PAYLOAD) {
                        throw new IOException("payload too large: " + len);
                    }
                    byte[] mask = null;
                    if (masked) {
                        mask = new byte[4];
                        readFully(mask);
                    }
                    byte[] payload = new byte[(int) len];
                    readFully(payload);
                    if (masked) {
                        for (int i = 0; i < payload.length; i++) {
                            payload[i] = (byte) (payload[i] ^ mask[i & 3]);
                        }
                    }
                    if (opcode == 0x8) { // close
                        sendFrame(0x8, new byte[0]);
                        break;
                    } else if (opcode == 0x9) { // ping
                        sendFrame(0xA, payload);
                    } else if (opcode == 0xA) { // pong
                        // ignore
                    } else if (opcode == 0x0) { // continuation
                        fragments.write(payload);
                        if (fin) {
                            if (fragmentOpcode == 0x1 && listener != null) {
                                listener.onText(new String(fragments.toByteArray(), UTF8));
                            }
                            fragments.reset();
                            fragmentOpcode = -1;
                        }
                    } else { // text/binary
                        if (fin) {
                            if (opcode == 0x1 && listener != null) {
                                listener.onText(new String(payload, UTF8));
                            }
                        } else {
                            fragmentOpcode = opcode;
                            fragments.reset();
                            fragments.write(payload);
                        }
                    }
                }
            } catch (IOException ignored) {
                // connection dropped
            } finally {
                open = false;
                closeQuietly();
                if (listener != null) {
                    listener.onClose();
                }
            }
        }

        private int readByte() throws IOException {
            int v = in.read();
            if (v == -1) {
                throw new EOFException();
            }
            return v;
        }

        private void readFully(byte[] buf) throws IOException {
            int off = 0;
            while (off < buf.length) {
                int n = in.read(buf, off, buf.length - off);
                if (n == -1) {
                    throw new EOFException();
                }
                off += n;
            }
        }

        public void close() {
            if (!open) {
                return;
            }
            open = false;
            try {
                sendFrameQuietly();
            } catch (IOException ignored) {
            }
            closeQuietly();
        }

        private void sendFrameQuietly() throws IOException {
            synchronized (writeLock) {
                ByteArrayOutputStream f = new ByteArrayOutputStream();
                f.write(0x88);
                int maskBit = maskOut ? 0x80 : 0;
                f.write(maskBit);
                if (maskOut) {
                    f.write(new byte[4]);
                }
                out.write(f.toByteArray());
                out.flush();
            }
        }

        private void closeQuietly() {
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }
}
