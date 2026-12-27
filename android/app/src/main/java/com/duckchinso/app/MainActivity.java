package com.duckchinso.app;

import android.os.Bundle;

import com.duckchinso.app.widget.WidgetBridgePlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // 위젯 데이터 다리: 웹에서 WidgetBridge.write 로 스냅샷을 넘긴다 (src/lib/widgetBridge.ts)
        registerPlugin(WidgetBridgePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
