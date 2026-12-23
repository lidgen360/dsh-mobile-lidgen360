package top.lidogenerator.dshmobile;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.HashSet;
import java.util.Set;

/** Small bridge for configuration that only the local launcher page may set. */
@CapacitorPlugin(name = "MobileBridge")
public class MobileBridgePlugin extends Plugin {

    @PluginMethod
    public void setTrustedOrigins(PluginCall call) {
        String raw = call.getString("origins", "");
        Set<String> origins = new HashSet<>();
        if (raw != null) {
            for (String line : raw.split("\\n")) {
                String trimmed = line.trim();
                if (!trimmed.isEmpty()) origins.add(trimmed);
            }
        }
        TrustedOrigins.replace(origins);
        JSObject result = new JSObject();
        result.put("ok", true);
        call.resolve(result);
    }
}
