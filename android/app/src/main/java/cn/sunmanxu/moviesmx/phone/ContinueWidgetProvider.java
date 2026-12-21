package cn.sunmanxu.moviesmx.phone;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.widget.RemoteViews;

/** 桌面「继续观看」小组件：显示最近一条观看记录，点一下直接进继续观看页 */
public class ContinueWidgetProvider extends AppWidgetProvider {

    static void updateAll(Context ctx) {
        try {
            AppWidgetManager mgr = AppWidgetManager.getInstance(ctx);
            ComponentName cn = new ComponentName(ctx, ContinueWidgetProvider.class);
            int[] ids = mgr.getAppWidgetIds(cn);
            if (ids != null && ids.length > 0) {
                for (int id : ids) updateOne(ctx, mgr, id);
            }
        } catch (Throwable ignore) {
            /* ignore */
        }
    }

    private static void updateOne(Context ctx, AppWidgetManager mgr, int widgetId) {
        RemoteViews views = new RemoteViews(ctx.getPackageName(), R.layout.widget_continue);
        SharedPreferences sp = ctx.getSharedPreferences("mx_widget", Context.MODE_PRIVATE);
        boolean has = sp.getBoolean("has", false);
        String title = sp.getString("title", "");
        String sub = sp.getString("sub", "");
        int progress = sp.getInt("progress", 0);
        if (has && title != null && !title.isEmpty()) {
            views.setTextViewText(R.id.widget_name, title);
            views.setTextViewText(R.id.widget_sub, sub == null || sub.isEmpty() ? "继续观看" : sub);
            views.setProgressBar(R.id.widget_progress, 100, Math.min(100, Math.max(0, progress)), false);
            views.setViewVisibility(R.id.widget_progress, android.view.View.VISIBLE);
        } else {
            views.setTextViewText(R.id.widget_name, "还没有观看记录");
            views.setTextViewText(R.id.widget_sub, "打开 MovieSMX 看一部片");
            views.setViewVisibility(R.id.widget_progress, android.view.View.GONE);
        }
        Intent open = new Intent(ctx, MainActivity.class);
        open.setAction(Intent.ACTION_VIEW);
        open.setData(Uri.parse("moviesmx://continue"));
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(ctx, 9922, open,
                android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.M
                        ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                        : PendingIntent.FLAG_UPDATE_CURRENT);
        views.setOnClickPendingIntent(R.id.widget_root, pi);
        mgr.updateAppWidget(widgetId, views);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        for (int id : appWidgetIds) updateOne(context, appWidgetManager, id);
    }
}