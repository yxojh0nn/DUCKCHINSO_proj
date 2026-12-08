import Capacitor
import WidgetKit

// 웹(src/lib/widgetBridge.ts)이 넘긴 스냅샷 JSON 을 App Group 저장소에 쓰고 위젯을 다시 그린다
// 설계: docs/멤버십_위젯_설계.md 3장. App Group 이름은 DuckWidget 과 같아야 한다
@objc(WidgetBridgePlugin)
public class WidgetBridgePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "WidgetBridgePlugin"
    public let jsName = "WidgetBridge"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "write", returnType: CAPPluginReturnPromise),
    ]

    private let appGroup = "group.com.duckchinso.app"
    private let maxBytes = 64_000

    @objc func write(_ call: CAPPluginCall) {
        guard let json = call.getString("json"), json.utf8.count <= maxBytes,
              let data = json.data(using: .utf8),
              (try? JSONSerialization.jsonObject(with: data)) != nil,
              let defaults = UserDefaults(suiteName: appGroup)
        else {
            call.reject("bad_request")
            return
        }
        defaults.set(json, forKey: "snapshot")
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve()
    }
}
