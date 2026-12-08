package com.duckchinso.app.widget;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;

// 4×2 위젯: 예매 오픈 한 줄 + 다가오는 공연 세 개
public class MediumWidgetProvider extends AppWidgetProvider {
    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] appWidgetIds) {
        for (int id : appWidgetIds) WidgetRender.render(context, manager, id, true);
    }
}
