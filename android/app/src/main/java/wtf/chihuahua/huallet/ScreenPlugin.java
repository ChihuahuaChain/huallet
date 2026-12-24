package wtf.chihuahua.huallet;

import android.view.View;
import android.view.WindowManager;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Full brightness while a QR code is shown full screen, so scanners read it easily, and system bars that match the page. */
@CapacitorPlugin(name = "HualletScreen")
public class ScreenPlugin extends Plugin {

    @PluginMethod
    public void setMaxBrightness(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        getActivity()
            .runOnUiThread(() -> {
                WindowManager.LayoutParams lp = getActivity().getWindow().getAttributes();
                // BRIGHTNESS_OVERRIDE_NONE hands control back to the system setting.
                lp.screenBrightness = on ? WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_FULL : WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
                getActivity().getWindow().setAttributes(lp);
                call.resolve();
            });
    }

    /** Colours the system bars like the page behind them: the theme chosen in Settings can differ from the device's. */
    @PluginMethod
    public void setTheme(PluginCall call) {
        boolean dark = Boolean.TRUE.equals(call.getBoolean("dark", false));
        getActivity()
            .runOnUiThread(() -> {
                View decor = getActivity().getWindow().getDecorView();
                decor.setBackgroundColor(getContext().getColor(dark ? R.color.page_dark : R.color.page_light));
                WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getActivity().getWindow(), decor);
                bars.setAppearanceLightStatusBars(!dark);
                bars.setAppearanceLightNavigationBars(!dark);
                call.resolve();
            });
    }

    @Override
    protected void handleOnPause() {
        WindowManager.LayoutParams lp = getActivity().getWindow().getAttributes();
        if (lp.screenBrightness != WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE) {
            lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
            getActivity().getWindow().setAttributes(lp);
        }
    }
}
