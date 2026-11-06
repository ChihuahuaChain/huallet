package wtf.chihuahua.huallet;

import android.content.pm.ApplicationInfo;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.WindowManager;
import android.widget.Toast;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(BiometricPlugin.class);
        registerPlugin(NfcPlugin.class);
        registerPlugin(ScreenPlugin.class);
        registerPlugin(LedgerPlugin.class);
        registerPlugin(DappPlugin.class);
        registerPlugin(ClipboardPlugin.class);
        super.onCreate(savedInstanceState);
        // Keep recovery phrases and balances out of screenshots, screen
        // recordings and the recent-apps preview. Debug builds stay capturable
        // for development.
        boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        if (!debuggable) getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
    }

    // Ignore touches while another app's window covers the wallet, and say why. On an approval
    // even a partial cover counts, since it can hide the details and leave the button exposed.
    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        int flags = ev.getFlags();
        boolean covered = (flags & MotionEvent.FLAG_WINDOW_IS_OBSCURED) != 0;
        if (!covered && (flags & MotionEvent.FLAG_WINDOW_IS_PARTIALLY_OBSCURED) != 0) {
            String url = getBridge().getWebView().getUrl();
            covered = url == null || url.contains("#/approve/");
        }
        if (covered) {
            if (ev.getActionMasked() == MotionEvent.ACTION_DOWN) {
                Toast.makeText(this, R.string.touch_obscured, Toast.LENGTH_LONG).show();
            }
            return true;
        }
        return super.dispatchTouchEvent(ev);
    }
}
