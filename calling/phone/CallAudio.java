import android.content.AttributionSource;
import android.content.Context;
import android.content.ContextWrapper;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaRecorder;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.os.Looper;

import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.Method;

/**
 * Call audio bridge, started with app_process as the adb shell user. Nothing is installed.
 *   probe : report what this phone allows. Opens no call and records nothing.
 *   run   : read a socket name and a one-time password from stdin, then serve
 *           the one connection that knows the password. Bytes in = agent voice (uplink),
 *           bytes out = caller voice (downlink). 16 kHz mono 16-bit PCM.
 */
public class CallAudio {
    static final int RATE = 16000;
    static final int FRAME = 640; // 20 ms
    static int RESERVE = 6;       // frames held before speaking

    static class ShellContext extends ContextWrapper {
        ShellContext(Context base) { super(base); }
        @Override public String getPackageName() { return "com.android.shell"; }
        @Override public String getOpPackageName() { return "com.android.shell"; }
        @Override public AttributionSource getAttributionSource() {
            return new AttributionSource.Builder(android.os.Process.myUid())
                    .setPackageName("com.android.shell").build();
        }
        @Override public int getDeviceId() { return 0; }
        @Override public Context getApplicationContext() { return this; }
    }

    static void log(String s) { System.err.println(s); System.err.flush(); }

    static Context context() throws Exception {
        Looper.prepareMainLooper();
        Class<?> at = Class.forName("android.app.ActivityThread");
        Constructor<?> c = at.getDeclaredConstructor();
        c.setAccessible(true);
        Object thread = c.newInstance();
        Field cur = at.getDeclaredField("sCurrentActivityThread");
        cur.setAccessible(true);
        cur.set(null, thread);
        Field sys = at.getDeclaredField("mSystemThread");
        sys.setAccessible(true);
        sys.setBoolean(thread, true);
        try {
            Class<?> cc = Class.forName("android.app.ConfigurationController");
            Class<?> ati = Class.forName("android.app.ActivityThreadInternal");
            Constructor<?> k = cc.getDeclaredConstructor(ati);
            k.setAccessible(true);
            Field f = at.getDeclaredField("mConfigurationController");
            f.setAccessible(true);
            f.set(thread, k.newInstance(thread));
        } catch (Throwable t) {
            log("note: configuration controller: " + t);
        }
        Method m = at.getDeclaredMethod("getSystemContext");
        m.setAccessible(true);
        return new ShellContext((Context) m.invoke(thread));
    }

    static AudioDeviceInfo telephony(AudioManager am, int flag) {
        for (AudioDeviceInfo d : am.getDevices(flag)) {
            if (d.getType() == AudioDeviceInfo.TYPE_TELEPHONY) return d;
        }
        return null;
    }

    static AudioTrack openTrack(Context ctx, AudioManager am) {
        AudioFormat f = new AudioFormat.Builder().setSampleRate(RATE)
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build();
        int min = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT);
        AudioTrack t = new AudioTrack.Builder().setContext(ctx)
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setAudioFormat(f)
                .setBufferSizeInBytes(Math.max(min, FRAME * 8))
                .setTransferMode(AudioTrack.MODE_STREAM).build();
        AudioDeviceInfo d = telephony(am, AudioManager.GET_DEVICES_OUTPUTS);
        boolean ok = d != null && t.setPreferredDevice(d);
        log("uplink: state=" + t.getState() + " telephonyDevice=" + (d != null) + " preferred=" + ok);
        if (!ok) {
            t.release();
            throw new IllegalStateException("no call uplink on this phone");
        }
        return t;
    }

    static AudioRecord openRecord(Context ctx) {
        AudioFormat f = new AudioFormat.Builder().setSampleRate(RATE)
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setChannelMask(AudioFormat.CHANNEL_IN_MONO).build();
        int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT);
        AudioRecord r = new AudioRecord.Builder().setContext(ctx)
                .setAudioSource(MediaRecorder.AudioSource.VOICE_DOWNLINK)
                .setAudioFormat(f)
                .setBufferSizeInBytes(Math.max(min, FRAME * 16)).build();
        log("downlink: state=" + r.getState());
        return r;
    }

    static void probe(Context ctx, AudioManager am) {
        log("mode=" + am.getMode() + " micMuted=" + am.isMicrophoneMute());
        log("telephonyOut=" + (telephony(am, AudioManager.GET_DEVICES_OUTPUTS) != null)
                + " telephonyIn=" + (telephony(am, AudioManager.GET_DEVICES_INPUTS) != null));
        try {
            Method m = AudioManager.class.getMethod("isPstnCallAudioInterceptable");
            log("pstnInterceptable=" + m.invoke(am));
        } catch (Throwable t) {
            log("pstnInterceptable: " + (t.getCause() != null ? t.getCause() : t));
        }
        try { openTrack(ctx, am).release(); } catch (Throwable t) { log("uplink failed: " + t); }
        try { openRecord(ctx).release(); } catch (Throwable t) { log("downlink failed: " + t); }
    }

    /** Waits for the connection that sends the right password and turns away every other one. */
    static LocalSocket trusted(LocalServerSocket server, byte[] password) throws Exception {
        while (true) {
            LocalSocket s = server.accept();
            try {
                int uid = s.getPeerCredentials().getUid();
                if (uid == 0 || uid == 2000) { // adb itself, never another app
                    s.setSoTimeout(3000);
                    byte[] got = new byte[password.length];
                    new java.io.DataInputStream(s.getInputStream()).readFully(got);
                    if (java.security.MessageDigest.isEqual(got, password)) {
                        s.setSoTimeout(0);
                        return s;
                    }
                }
            } catch (java.io.IOException e) { /* too slow, or gone */ }
            log("turned away a connection without the password");
            try { s.close(); } catch (java.io.IOException e) { }
        }
    }

    /** Frames from the PC: type byte (1 audio, 2 flush), length (2 bytes), data. */
    static void run(Context ctx, final AudioManager am) throws Exception {
        String[] secret = new java.io.BufferedReader(new java.io.InputStreamReader(System.in)).readLine().trim().split(" ");
        if (secret.length != 2 || secret[1].length() != 64) throw new IllegalArgumentException("no password given");
        LocalServerSocket server = new LocalServerSocket(secret[0]);
        android.net.wifi.WifiManager.WifiLock lock = null;
        try {
            lock = ((android.net.wifi.WifiManager) ctx.getSystemService(Context.WIFI_SERVICE))
                    .createWifiLock(4 /* low latency */, "claude-call");
            lock.setReferenceCounted(false);
            lock.acquire();
            log("wifi lock held=" + lock.isHeld());
        } catch (Throwable t) { log("wifi lock unavailable: " + t); }
        log("READY");
        final LocalSocket s = trusted(server, secret[1].getBytes("US-ASCII"));
        final boolean wasMuted = am.isMicrophoneMute();
        final AudioTrack track = openTrack(ctx, am);
        final AudioRecord rec = openRecord(ctx);
        final boolean[] live = {true};
        final java.util.ArrayDeque<byte[]> q = new java.util.ArrayDeque<>();
        final int[] stat = new int[3]; // breaks, broken ms, spoken frames
        try {
            am.setMicrophoneMute(true); // keep room noise off the line
            rec.startRecording();
            track.play();
            log("STREAMING recording=" + rec.getRecordingState() + " playing=" + track.getPlayState());
            Thread down = new Thread() {
                @Override public void run() {
                    byte[] b = new byte[FRAME];
                    try {
                        OutputStream o = s.getOutputStream();
                        while (live[0]) {
                            int n = rec.read(b, 0, b.length);
                            if (n < 0) { log("downlink read error " + n); break; }
                            if (n > 0) o.write(b, 0, n);
                        }
                    } catch (Throwable t) { if (live[0]) log("downlink ended: " + t); }
                }
            };
            down.start();
            Thread play = new Thread() {
                @Override public void run() {
                    android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_URGENT_AUDIO);
                    byte[] quiet = new byte[FRAME];
                    boolean speaking = false;
                    long next = System.nanoTime(), first = 0, dry = 0;
                    while (live[0]) {
                        byte[] f = null;
                        long now = System.nanoTime();
                        synchronized (q) {
                            if (!speaking && !q.isEmpty()) {
                                if (first == 0) first = now;
                                if (q.size() >= RESERVE || now - first > RESERVE * 20000000L) speaking = true;
                            }
                            if (speaking) f = q.poll();
                        }
                        if (f != null) {
                            stat[2]++;
                            if (dry != 0) {
                                long gap = (now - dry) / 1000000;
                                if (gap < 300) { stat[0]++; stat[1] += gap; }
                                dry = 0;
                            }
                        } else if (speaking) {
                            speaking = false; first = 0; dry = now;
                        }
                        track.write(f != null ? f : quiet, 0, FRAME, AudioTrack.WRITE_NON_BLOCKING);
                        next += 20000000L;
                        long wait = next - System.nanoTime();
                        if (wait > 0) {
                            try { Thread.sleep(wait / 1000000, (int) (wait % 1000000)); } catch (InterruptedException e) { }
                        } else if (wait < -200000000L) next = System.nanoTime();
                    }
                }
            };
            play.start();
            java.io.DataInputStream in = new java.io.DataInputStream(
                    new java.io.BufferedInputStream(s.getInputStream(), 16384));
            boolean reported = false;
            while (true) {
                int type = in.read();
                if (type < 0) break;
                int len = in.readUnsignedShort();
                byte[] b = new byte[len];
                in.readFully(b);
                synchronized (q) {
                    if (type == 1 && len == FRAME) q.add(b);
                    else if (type == 2) q.clear();
                }
                if (!reported) {
                    AudioDeviceInfo d = track.getRoutedDevice();
                    if (d != null) { log("uplink routed to type " + d.getType() + " (18 = telephony)"); reported = true; }
                }
            }
        } finally {
            live[0] = false;
            log("voice: spokenMs=" + stat[2] * 20 + " breaks=" + stat[0] + " brokenMs=" + stat[1]);
            try { am.setMicrophoneMute(wasMuted); } catch (Throwable t) { log("mic restore: " + t); }
            try { if (lock != null) lock.release(); } catch (Throwable t) { }
            try { Thread.sleep(60); track.release(); } catch (Throwable t) { }
            try { rec.stop(); rec.release(); } catch (Throwable t) { }
            try { s.close(); server.close(); } catch (Throwable t) { }
            log("DONE micMuted=" + am.isMicrophoneMute());
        }
    }

    public static void main(String[] a) {
        int code = 0;
        try {
            Context ctx = context();
            AudioManager am = (AudioManager) AudioManager.class
                    .getDeclaredConstructor(Context.class).newInstance(ctx);
            if (a.length > 1) RESERVE = Math.max(1, Math.min(40, Integer.parseInt(a[1]) / 20));
            if (a.length > 0 && a[0].equals("run")) run(ctx, am); else probe(ctx, am);
        } catch (Throwable t) {
            log("FAILED " + t);
            t.printStackTrace();
            code = 1;
        }
        System.exit(code);
    }
}
