package wtf.chihuahua.huallet;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PersistableBundle;
import android.os.SystemClock;
import android.text.TextUtils;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Copies secrets to the clipboard, marked sensitive so the system keeps them out
 * of previews (API 33+), and clears them after a delay if they are still there.
 * A clip is recognised by its label, so the secret isn't kept here or read back.
 * Android hides the clipboard from an app without window focus (API 29+): a clear
 * that falls due then waits until the app has focus again, since clearing without
 * looking could erase what the user copied elsewhere.
 */
@CapacitorPlugin(name = "HualletClipboard")
public class ClipboardPlugin extends Plugin {

    private static final String LABEL = "huallet-sensitive";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable clearWhenDue = this::clearIfDue;
    // Starts out due: a clip still here at startup was left by an earlier process.
    private boolean pending = true;
    private long clearAt = 0;

    @Override
    public void load() {
        getActivity()
            .getWindow()
            .getDecorView()
            .getViewTreeObserver()
            .addOnWindowFocusChangeListener(hasFocus -> {
                if (hasFocus) clearIfDue();
            });
    }

    @PluginMethod
    public void copySensitive(PluginCall call) {
        String text = call.getString("text");
        Integer clearAfterMs = call.getInt("clearAfterMs");
        if (text == null || clearAfterMs == null) {
            call.reject("Missing text or delay");
            return;
        }
        handler.post(() -> {
            try {
                ClipData clip = ClipData.newPlainText(LABEL, text);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    PersistableBundle extras = new PersistableBundle();
                    extras.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true);
                    clip.getDescription().setExtras(extras);
                }
                clipboard().setPrimaryClip(clip);
                pending = true;
                clearAt = SystemClock.elapsedRealtime() + clearAfterMs;
                handler.removeCallbacks(clearWhenDue);
                handler.postDelayed(clearWhenDue, clearAfterMs);
                call.resolve();
            } catch (Exception e) {
                call.reject("Could not copy", e);
            }
        });
    }

    private void clearIfDue() {
        if (!pending || SystemClock.elapsedRealtime() < clearAt) return;
        ClipboardManager cm = clipboard();
        ClipDescription description = cm.getPrimaryClipDescription();
        if (description == null) return;
        pending = false;
        if (!TextUtils.equals(LABEL, description.getLabel())) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) cm.clearPrimaryClip();
        else cm.setPrimaryClip(ClipData.newPlainText("", ""));
    }

    private ClipboardManager clipboard() {
        return (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
    }
}
