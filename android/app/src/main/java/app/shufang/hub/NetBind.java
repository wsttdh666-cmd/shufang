package app.shufang.hub;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.ParcelFileDescriptor;
import java.io.FileDescriptor;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import javax.net.SocketFactory;

// 开着 VPN 时，让小说站的请求绕开 VPN、直接走 WiFi/流量。
// 这些站服务器在境外，VPN 会把它们拐去代理线路，而代理那头常常连不上或被站点拒绝；直连反而秒开。
// 做法：找到真正的上网网卡（wlan0 之类），把 socket 钉在这张网卡上。
final class NetBind {
    private static boolean libOk;
    static {
        try { System.loadLibrary("netbind"); libOk = true; } catch (Throwable t) { libOk = false; }
    }

    private static native int nativeBind(int fd, String ifname);

    // 当前要绕开 VPN 时该用的底层网络；没开 VPN（或拿不到）返回 null，表示照常走就行
    static final class Target {
        final String ifname;
        final Network network;
        Target(String ifname, Network network) { this.ifname = ifname; this.network = network; }
    }

    static Target find(Context ctx) {
        try {
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return null;
            boolean vpn = false;
            Network wifi = null, cell = null, other = null;
            for (Network n : cm.getAllNetworks()) {
                NetworkCapabilities nc = cm.getNetworkCapabilities(n);
                if (nc == null) continue;
                if (nc.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) { vpn = true; continue; }
                if (!nc.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) continue;
                if (nc.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) wifi = n;
                else if (nc.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) cell = n;
                else other = n;
            }
            if (!vpn) return null;
            Network pick = wifi != null ? wifi : cell != null ? cell : other;
            if (pick == null) return null;
            LinkProperties lp = cm.getLinkProperties(pick);
            String name = lp == null ? null : lp.getInterfaceName();
            if (name == null || name.isEmpty()) return null;
            return new Target(name, pick);
        } catch (Throwable t) {
            return null;
        }
    }

    // VPN 用「假 IP」模式时（198.18.x.x），域名解析出来的不是真地址，绕开 VPN 也连不上，这种情况不绕
    static boolean resolvable(String host) {
        try {
            for (InetAddress a : InetAddress.getAllByName(host)) {
                byte[] b = a.getAddress();
                if (b.length == 4 && (b[0] & 0xff) == 198 && ((b[1] & 0xff) == 18 || (b[1] & 0xff) == 19)) return false;
            }
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    // 把 socket 钉到网卡上。成功返回 true。
    static boolean bind(Socket s, Target t) {
        try {
            if (!s.isBound()) s.bind(new InetSocketAddress(0));   // 先落地，才有文件描述符可用
        } catch (IOException e) {
            return false;
        }
        ParcelFileDescriptor pfd = null;
        try {
            pfd = ParcelFileDescriptor.fromSocket(s);
            if (libOk && nativeBind(pfd.getFd(), t.ifname) == 0) return true;
            // 原生库不可用时的备用：系统内部同名方法
            try {
                Class<?> os = Class.forName("android.system.Os");
                os.getMethod("setsockoptIfreq", FileDescriptor.class, int.class, int.class, String.class)
                    .invoke(null, pfd.getFileDescriptor(), 1 /* SOL_SOCKET */, 25 /* SO_BINDTODEVICE */, t.ifname);
                return true;
            } catch (Throwable ignore) {}
        } catch (Throwable ignore) {
        } finally {
            if (pfd != null) try { pfd.close(); } catch (Throwable ignore) {}
        }
        // 再备用：系统正规接口（VPN 允许绕过时才行）
        try { t.network.bindSocket(s); return true; } catch (Throwable ignore) {}
        return false;
    }

    // 给 OkHttp 用：它建的每个连接都钉在底层网卡上；钉不上就抛错，由上层退回普通走法
    static SocketFactory factory(final Target t) {
        return new SocketFactory() {
            private Socket make() throws IOException {
                Socket s = new Socket();
                if (!bind(s, t)) { try { s.close(); } catch (Throwable ignore) {} throw new IOException("bind-failed"); }
                return s;
            }
            @Override public Socket createSocket() throws IOException { return make(); }
            @Override public Socket createSocket(String host, int port) throws IOException {
                Socket s = make(); s.connect(new InetSocketAddress(host, port)); return s;
            }
            @Override public Socket createSocket(String host, int port, InetAddress localHost, int localPort) throws IOException {
                return createSocket(host, port);
            }
            @Override public Socket createSocket(InetAddress host, int port) throws IOException {
                Socket s = make(); s.connect(new InetSocketAddress(host, port)); return s;
            }
            @Override public Socket createSocket(InetAddress address, int port, InetAddress localAddress, int localPort) throws IOException {
                return createSocket(address, port);
            }
        };
    }
}
