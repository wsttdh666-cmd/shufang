LOCAL_PATH := $(call my-dir)
include $(CLEAR_VARS)
LOCAL_MODULE := netbind
LOCAL_SRC_FILES := netbind.c
include $(BUILD_SHARED_LIBRARY)
