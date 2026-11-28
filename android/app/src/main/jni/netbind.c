// 把一个 socket 钉在指定网卡上（SO_BINDTODEVICE），让它不走 VPN 的虚拟网卡。
#include <jni.h>
#include <errno.h>
#include <string.h>
#include <sys/socket.h>

JNIEXPORT jint JNICALL
Java_app_shufang_hub_NetBind_nativeBind(JNIEnv *env, jclass clazz, jint fd, jstring ifname) {
    if (ifname == NULL) return EINVAL;
    const char *name = (*env)->GetStringUTFChars(env, ifname, NULL);
    if (name == NULL) return ENOMEM;
    int r = setsockopt(fd, SOL_SOCKET, SO_BINDTODEVICE, name, (socklen_t) (strlen(name) + 1));
    int e = r == 0 ? 0 : errno;
    (*env)->ReleaseStringUTFChars(env, ifname, name);
    return e;
}
