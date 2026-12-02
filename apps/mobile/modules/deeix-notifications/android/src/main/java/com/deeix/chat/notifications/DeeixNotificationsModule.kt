package com.deeix.chat.notifications

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val COMPLETION_CHANNEL = "deeix_chat_completion"

class DeeixNotificationsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("DeeixNotifications")

    AsyncFunction("isEnabled") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      manager.areNotificationsEnabled() &&
        (Build.VERSION.SDK_INT < Build.VERSION_CODES.O ||
          manager.getNotificationChannel(COMPLETION_CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE)
    }

    AsyncFunction("notifyCompletion") { id: String, title: String, message: String, channelName: String ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (!manager.areNotificationsEnabled()) return@AsyncFunction false
      val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        manager.createNotificationChannel(NotificationChannel(COMPLETION_CHANNEL, channelName, NotificationManager.IMPORTANCE_DEFAULT))
        Notification.Builder(context, COMPLETION_CHANNEL)
      } else {
        @Suppress("DEPRECATION")
        Notification.Builder(context).setDefaults(Notification.DEFAULT_ALL)
      }
      val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
      if (launch != null) {
        launch.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        builder.setContentIntent(PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
      }
      val notification = builder
        .setContentTitle(title)
        .setContentText(message)
        .setSmallIcon(android.R.drawable.stat_notify_chat)
        .setAutoCancel(true)
        .setOnlyAlertOnce(true)
        .setVisibility(Notification.VISIBILITY_PRIVATE)
        .build()
      try {
        manager.notify(id, 1, notification)
        true
      } catch (_: SecurityException) {
        false
      }
    }
  }
}
