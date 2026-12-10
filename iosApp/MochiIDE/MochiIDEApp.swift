import SwiftUI
import WebKit
import MochiShared

/// iOS cannot run a local shell (no exec/ptrace in the App Store sandbox), so Mochi IDE on
/// iPhone/iPad is a client: it opens a Mochi IDE host (PC or Android) over the hotspot. The
/// hotspot lobby (port 9000) gives this device its own isolated port and workspace, and the
/// integrated terminal runs on that host.
@main
struct MochiIDEApp: App {
    var body: some Scene {
        WindowGroup { ContentView() }
    }
}

struct ContentView: View {
    @AppStorage("mochi.remoteHost") private var saved = ""
    @State private var input = ""
    @State private var url: URL?
    @State private var error = ""

    var body: some View {
        if let url {
            RemoteIdeView(url: url)
                .ignoresSafeArea(edges: .bottom)
                .toolbar { Button("Host") { self.url = nil } }
        } else {
            VStack(alignment: .leading, spacing: 14) {
                Text("Mochi IDE v\(MochiIde.shared.version)").font(.title2.bold())
                Text("Terminal: \(TerminalPlanKt.planTerminal(host: Platform_iosKt.detectHost()).summary)")
                    .font(.footnote).foregroundStyle(.secondary)
                TextField("Host IP, e.g. 192.168.43.1 or 192.168.43.1:9003", text: $input)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .textFieldStyle(.roundedBorder)
                Button("Connect") { connect(input) }.buttonStyle(.borderedProminent)
                if !error.isEmpty { Text(error).foregroundStyle(.red).font(.footnote) }
                Spacer()
            }
            .padding(24)
            .onAppear {
                input = saved
                if !saved.isEmpty { connect(saved) }
            }
        }
    }

    private func connect(_ raw: String) {
        guard let host = RemoteHost.companion.parse(input: raw), let u = URL(string: host.url(path: "/")) else {
            error = "Enter the host's IP (and optional port) shown in Mochi IDE → Hotspot."
            return
        }
        saved = raw
        error = ""
        url = u
    }
}

struct RemoteIdeView: UIViewRepresentable {
    let url: URL

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default() // keeps the device cookie = same port + workspace
        let web = WKWebView(frame: .zero, configuration: config)
        web.allowsBackForwardNavigationGestures = true
        web.load(URLRequest(url: url))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}
}
