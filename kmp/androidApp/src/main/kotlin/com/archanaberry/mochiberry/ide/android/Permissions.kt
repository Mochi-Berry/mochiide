package com.archanaberry.mochiberry.ide.android

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.PowerManager
import android.provider.Settings
import java.io.File

/**
 * Full shared-storage access (not SAF, not Android/data): the IDE and the Alpine shell work on
 * /sdcard like a desktop file system. Android 11+ calls this "All files access"
 * (MANAGE_EXTERNAL_STORAGE); Android 10 and older use READ/WRITE_EXTERNAL_STORAGE.
 *
 * Also asks once to be excluded from battery optimisation, so the background IDE service is not
 * killed while a build or terminal session runs.
 */
object Permissions {
    const val REQUEST_STORAGE = 41
    private const val PREFS = "mochi-permissions"

    fun sharedStorageRoot(): File = Environment.getExternalStorageDirectory()

    fun hasAllFilesAccess(context: Context): Boolean =
        if (Build.VERSION.SDK_INT >= 30) Environment.isExternalStorageManager()
        else context.checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED

    /** Asks for whatever is still missing. Returns true if a system screen/dialog was opened. */
    fun requestIfNeeded(activity: Activity, askStorage: Boolean = true, askBattery: Boolean = true): Boolean {
        val prefs = activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (askStorage && !hasAllFilesAccess(activity)) {
            if (Build.VERSION.SDK_INT >= 30) {
                val app = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:${activity.packageName}"))
                val opened = runCatching { activity.startActivity(app) }.isSuccess ||
                    runCatching { activity.startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)) }.isSuccess
                if (opened) return true
            } else {
                activity.requestPermissions(
                    arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE),
                    REQUEST_STORAGE
                )
                return true
            }
        }
        if (askBattery && !prefs.getBoolean("asked-battery", false) && !ignoresBatteryOptimizations(activity)) {
            prefs.edit().putBoolean("asked-battery", true).apply()
            @Suppress("BatteryLife")
            val i = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${activity.packageName}"))
            if (runCatching { activity.startActivity(i) }.isSuccess) return true
        }
        return false
    }

    fun ignoresBatteryOptimizations(context: Context): Boolean =
        context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName)
}
