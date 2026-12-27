package com.duckchinso.app.widget;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.view.View;
import android.widget.RemoteViews;

import com.duckchinso.app.MainActivity;
import com.duckchinso.app.R;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.temporal.ChronoUnit;

// 위젯 그리기. 글자 규칙은 src/lib/widgetSnapshot.ts 와 같다 (특수문자 없이: '3일 남음', '12월 14일 일요일', '오후 8시')
// 날짜·시각은 기기 시간이 아니라 서울 시간 기준. 위젯은 앱이 쓴 스냅샷만 읽는다
final class WidgetRender {
    static final String PREFS = "duck_widget";
    static final String KEY = "snapshot";
    private static final ZoneId KST = ZoneId.of("Asia/Seoul");
    private static final String[] WEEK = {"월", "화", "수", "목", "금", "토", "일"};

    private WidgetRender() {}

    static void refreshAll(Context c) {
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        for (Class<?> k : new Class<?>[]{SmallWidgetProvider.class, MediumWidgetProvider.class}) {
            boolean medium = k == MediumWidgetProvider.class;
            for (int id : m.getAppWidgetIds(new ComponentName(c, k))) render(c, m, id, medium);
        }
    }

    static String remaining(long days) {
        if (days == 0) return "오늘";
        if (days == 1) return "내일";
        return days + "일 남음";
    }

    static String shortDay(LocalDate d) { return d.getMonthValue() + "월 " + d.getDayOfMonth() + "일"; }

    static String longDay(LocalDate d) { return shortDay(d) + " " + WEEK[d.getDayOfWeek().getValue() - 1] + "요일"; }

    static String time(ZonedDateTime t) {
        int h = t.getHour();
        int m = t.getMinute();
        String ampm = h < 12 ? "오전" : "오후";
        int h12 = h % 12 == 0 ? 12 : h % 12;
        return m == 0 ? ampm + " " + h12 + "시" : ampm + " " + h12 + "시 " + m + "분";
    }

    static void render(Context c, AppWidgetManager mgr, int id, boolean medium) {
        RemoteViews v = new RemoteViews(c.getPackageName(), medium ? R.layout.widget_medium : R.layout.widget_small);
        int ink = c.getColor(R.color.widget_ink);
        int graphite = c.getColor(R.color.widget_graphite);
        v.setInt(R.id.logo, "setColorFilter", ink);
        String route = "/calendar";
        try {
            JSONObject s = readSnapshot(c);
            String state = s.optString("state");
            if (!"member".equals(state)) {
                showMessage(v, medium, "덕친소에 로그인하면 볼 수 있어요", ink, graphite);
            } else if (isExpired(s)) {
                showMessage(v, medium, "멤버십 회원 전용 위젯이에요", ink, graphite);
            } else {
                LocalDate today = ZonedDateTime.now(KST).toLocalDate();
                v.setViewVisibility(R.id.body, View.GONE);
                if (medium) {
                    renderMedium(c, v, s, today, ink, graphite);
                } else {
                    route = renderSmall(v, s, today, ink, graphite, route);
                }
            }
        } catch (Exception e) {
            showMessage(v, medium, "앱을 열면 새로 불러와요", ink, graphite);
        }
        v.setOnClickPendingIntent(R.id.root, tap(c, route));
        mgr.updateAppWidget(id, v);
    }

    // 구독이 끝났으면 위젯도 스스로 잠근다 (앱을 안 열어도)
    private static boolean isExpired(JSONObject s) throws Exception {
        String until = s.optString("memberUntil", "");
        return until.length() > 0 && OffsetDateTime.now().isAfter(OffsetDateTime.parse(until));
    }

    // 로그인 안내·잠금·오류: 제목 한 줄과 안내 한 줄만 보이게 (두 크기가 가진 칸만 건드린다)
    private static void showMessage(RemoteViews v, boolean medium, String message, int ink, int graphite) {
        setText(v, R.id.head, "덕친소", graphite);
        setText(v, R.id.body, message, ink);
        v.setViewVisibility(R.id.body, View.VISIBLE);
        if (medium) {
            v.setViewVisibility(R.id.ticket, View.GONE);
            v.setViewVisibility(R.id.empty, View.GONE);
            v.setViewVisibility(R.id.row1, View.GONE);
            v.setViewVisibility(R.id.row2, View.GONE);
            v.setViewVisibility(R.id.row3, View.GONE);
        } else {
            v.setViewVisibility(R.id.big, View.GONE);
            v.setViewVisibility(R.id.name, View.GONE);
            v.setViewVisibility(R.id.date, View.GONE);
        }
    }

    private static String renderSmall(RemoteViews v, JSONObject s, LocalDate today, int ink, int graphite, String fallback) throws Exception {
        setText(v, R.id.head, "다음 공연", graphite);
        v.setViewVisibility(R.id.name, View.VISIBLE);
        v.setViewVisibility(R.id.date, View.VISIBLE);
        JSONObject t = firstTicket(s, today, 1);
        if (t != null) {
            ZonedDateTime at = OffsetDateTime.parse(t.getString("at")).atZoneSameInstant(KST);
            long diff = ChronoUnit.DAYS.between(today, at.toLocalDate());
            setText(v, R.id.head, "예매 오픈", graphite);
            setText(v, R.id.big, remaining(diff) + " " + time(at), ink);
            setText(v, R.id.name, t.getString("title"), ink);
            setText(v, R.id.date, longDay(at.toLocalDate()), graphite);
            return "/concert/" + t.getString("id");
        }
        JSONObject c = firstConcert(s, today);
        if (c == null) {
            setText(v, R.id.head, "덕친소", graphite);
            setText(v, R.id.big, "", ink);
            setText(v, R.id.name, "다가오는 관심 공연이 없어요", ink);
            setText(v, R.id.date, "눌러서 공연 둘러보기", graphite);
            return fallback;
        }
        LocalDate d = LocalDate.parse(c.getJSONArray("days").getString(0));
        setText(v, R.id.big, remaining(ChronoUnit.DAYS.between(today, d)), ink);
        setText(v, R.id.name, c.getString("title"), ink);
        setText(v, R.id.date, longDay(d), graphite);
        return "/concert/" + c.getString("id");
    }

    private static void renderMedium(Context c, RemoteViews v, JSONObject s, LocalDate today, int ink, int graphite) throws Exception {
        setText(v, R.id.head, "다가오는 공연", graphite);
        JSONObject t = firstTicket(s, today, Integer.MAX_VALUE);
        if (t != null) {
            ZonedDateTime at = OffsetDateTime.parse(t.getString("at")).atZoneSameInstant(KST);
            long diff = ChronoUnit.DAYS.between(today, at.toLocalDate());
            v.setViewVisibility(R.id.ticket, View.VISIBLE);
            setText(v, R.id.ticket_label, "예매 오픈", graphite);
            setText(v, R.id.ticket_value, remaining(diff) + " " + time(at), ink);
            setText(v, R.id.ticket_name, t.getString("title"), ink);
        } else {
            v.setViewVisibility(R.id.ticket, View.GONE);
        }
        int[] rows = {R.id.row1, R.id.row2, R.id.row3};
        int[] bars = {R.id.bar1, R.id.bar2, R.id.bar3};
        int[] days = {R.id.day1, R.id.day2, R.id.day3};
        int[] names = {R.id.name1, R.id.name2, R.id.name3};
        int[] dates = {R.id.date1, R.id.date2, R.id.date3};
        JSONArray list = s.optJSONArray("concerts");
        int shown = 0;
        for (int i = 0; list != null && i < list.length() && shown < 3; i++) {
            JSONObject item = list.getJSONObject(i);
            LocalDate d = firstDay(item, today);
            if (d == null) continue;
            v.setViewVisibility(rows[shown], View.VISIBLE);
            v.setInt(bars[shown], "setBackgroundColor", Color.parseColor(item.getString("color")));
            setText(v, days[shown], remaining(ChronoUnit.DAYS.between(today, d)), ink);
            setText(v, names[shown], item.getString("title"), ink);
            setText(v, dates[shown], shortDay(d), graphite);
            shown++;
        }
        for (int i = shown; i < 3; i++) v.setViewVisibility(rows[i], View.GONE);
        if (shown == 0) {
            v.setViewVisibility(R.id.empty, View.VISIBLE);
            setText(v, R.id.empty, "다가오는 관심 공연이 없어요", graphite);
        } else {
            v.setViewVisibility(R.id.empty, View.GONE);
        }
    }

    private static JSONObject readSnapshot(Context c) throws Exception {
        String json = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null);
        if (json == null) return new JSONObject().put("state", "signed_out");
        return new JSONObject(json);
    }

    // 작은 위젯은 오늘·내일 오픈만 (maxAhead 일 안), 중간 위젯은 가까운 오픈을 전부
    private static JSONObject firstTicket(JSONObject s, LocalDate today, int maxAhead) throws Exception {
        JSONArray list = s.optJSONArray("ticketOpens");
        if (list == null) return null;
        for (int i = 0; i < list.length(); i++) {
            JSONObject t = list.getJSONObject(i);
            ZonedDateTime at = OffsetDateTime.parse(t.getString("at")).atZoneSameInstant(KST);
            if (!at.toLocalDate().isAfter(today.plusDays(maxAhead))) return t;
        }
        return null;
    }

    private static JSONObject firstConcert(JSONObject s, LocalDate today) throws Exception {
        JSONArray list = s.optJSONArray("concerts");
        if (list == null) return null;
        for (int i = 0; i < list.length(); i++) {
            if (firstDay(list.getJSONObject(i), today) != null) return list.getJSONObject(i);
        }
        return null;
    }

    // 오늘 이후 가장 가까운 날 (스냅샷의 날짜는 오름차순)
    private static LocalDate firstDay(JSONObject concert, LocalDate today) throws Exception {
        JSONArray days = concert.optJSONArray("days");
        if (days == null) return null;
        for (int i = 0; i < days.length(); i++) {
            LocalDate d = LocalDate.parse(days.getString(i));
            if (!d.isBefore(today)) return d;
        }
        return null;
    }

    private static void setText(RemoteViews v, int id, String text, int color) {
        v.setTextViewText(id, text);
        v.setTextColor(id, color);
    }

    private static PendingIntent tap(Context c, String path) {
        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse("com.duckchinso.app://widget" + path));
        i.setClass(c, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(c, path.hashCode(), i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
