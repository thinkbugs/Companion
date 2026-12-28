package com.ubt.companion.job;

/** Pure route selection: native cellular > data audio bridge > backend phone gateway (0.9.164). */
public final class CallRoutePolicy {
    public static final String NATIVE = "native";
    public static final String BRIDGE = "bridge";
    public static final String GATEWAY = "gateway";
    public static final String NONE = "none";

    private CallRoutePolicy() {
    }

    public static String choose(boolean nativeAvailable, boolean bridgeReady, boolean gatewayReady) {
        if (nativeAvailable) {
            return NATIVE;
        }
        if (bridgeReady) {
            return BRIDGE;
        }
        if (gatewayReady) {
            return GATEWAY;
        }
        return NONE;
    }

    public static boolean isBridge(String route) {
        return BRIDGE.equals(route);
    }

    public static boolean isGateway(String route) {
        return GATEWAY.equals(route);
    }

    public static String routeNote(String route) {
        if (BRIDGE.equals(route)) {
            return "data_audio_bridge_duplex";
        }
        if (GATEWAY.equals(route)) {
            return "phone_gateway_audio_on_phone";
        }
        if (NATIVE.equals(route)) {
            return "native_cellular_audio_on_robot";
        }
        return "no_route";
    }
}
