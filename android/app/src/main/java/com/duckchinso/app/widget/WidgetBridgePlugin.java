package com.duckchinso.app.widget;

import android.content.Context;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

// 웹 코드(src/lib/widgetBridge.ts)가 넘긴 스냅샷 JSON 을 기기 공용 저장소에 쓰고 위젯을 다시 그린다
@CapacitorPlugin(name = "WidgetBridge")
public class WidgetBridgePlugin extends Plugin {
    private static final int MAX_BYTES = 64_000;

    @PluginMethod
    public void write(PluginCall call) {
        String json = call.getString("json");
        if (json == null || json.length() > MAX_BYTES) {
            call.reject("bad_request");
            return;
        }
        try {
            new JSONObject(json);
        } catch (Exception e) {
            call.reject("bad_request");
            return;
        }
        Context c = getContext();
        c.getSharedPreferences(WidgetRender.PREFS, Context.MODE_PRIVATE).edit().putString(WidgetRender.KEY, json).apply();
        WidgetRender.refreshAll(c);
        call.resolve();
    }
}
