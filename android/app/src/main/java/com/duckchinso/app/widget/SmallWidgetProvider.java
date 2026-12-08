package com.duckchinso.app.widget;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;

// 2×2 위젯: 가장 급한 것 하나 (오늘·내일 예매 오픈이 있으면 그것, 없으면 다음 공연)
public class SmallWidgetProvider extends AppWidgetProvider {
    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] appWidgetIds) {
        for (int id : appWidgetIds) WidgetRender.render(context, manager, id, false);
    }
}
