// Muxy Touch Bar helper.
//
// Shows Muxy's coding agents on the Touch Bar. A small item in the Control
// Strip is always visible and counts the agents that need you and the ones that
// are working; tapping it opens a full-width bar with every agent (or every
// project), and tapping one of those jumps to it in Muxy.
//
// Data comes from the muxy command line tool (`muxy activity list`,
// `muxy project list`), which answers in a few milliseconds, so the helper
// polls it once a second. Jumping uses `muxy session show`, then brings Muxy to
// the front.
//
// Apps can only put items in the Control Strip, or show a bar while they are in
// the background, through private DFRFoundation and NSTouchBar calls. Each is
// looked up at runtime and skipped if it is missing, so a future macOS that
// drops them makes the helper do nothing rather than crash.
//
// The extension's background script compiles this file with `xcrun swiftc` and
// starts it; the helper writes its PID to --ready-file once it has left the
// script's process group. It quits when Muxy quits, when the extension is
// disabled, or on SIGTERM. SIGUSR1 opens the full bar.

import AppKit

// MARK: - Options

struct Options {
    var cli = "/Applications/Muxy.app/Contents/MacOS/muxy"
    var extensionID = "touchbar"
    var showIdle = true
    var popOnAttention = false
    var collapseAfter: TimeInterval = 10
    var readyFile: String? = nil

    static func parse(_ args: [String]) -> Options {
        var o = Options()
        var i = 1
        func truthy(_ s: String) -> Bool { ["1", "true", "yes", "on"].contains(s.lowercased()) }
        while i + 1 < args.count {
            let key = args[i], value = args[i + 1]
            switch key {
            case "--cli": if !value.isEmpty { o.cli = value }
            case "--extension": if !value.isEmpty { o.extensionID = value }
            case "--show-idle": o.showIdle = truthy(value)
            case "--pop": o.popOnAttention = truthy(value)
            case "--ready-file": o.readyFile = value
            case "--collapse-after": if let n = Double(value), n >= 3 { o.collapseAfter = min(n, 120) }
            default: break
            }
            i += 2
        }
        return o
    }
}

let options = Options.parse(CommandLine.arguments)
let muxyBundleID = "com.muxy.app"
// A fixed domain: each build has its own executable name, which would otherwise name the domain.
let preferences = UserDefaults(suiteName: "app.muxy.touchbar") ?? .standard

func log(_ message: String) {
    let stamp = ISO8601DateFormatter().string(from: Date())
    print("\(stamp) \(message)")
    fflush(stdout)
}

// MARK: - Private Touch Bar API

enum SystemBar {
    private typealias PresenceFn = @convention(c) (NSString, Bool) -> Void
    private typealias CloseBoxFn = @convention(c) (Bool) -> Void
    private typealias PresentFn = @convention(c) (AnyObject, Selector, NSTouchBar, Int64, NSString) -> Void

    private static let dfr = dlopen("/System/Library/PrivateFrameworks/DFRFoundation.framework/DFRFoundation", RTLD_NOW)

    static var available: Bool {
        dfr != nil && dlsym(dfr, "DFRElementSetControlStripPresenceForIdentifier") != nil
            && (NSTouchBarItem.self as AnyObject).responds(to: NSSelectorFromString("addSystemTrayItem:"))
    }

    static func setPresence(_ id: NSTouchBarItem.Identifier, _ present: Bool) {
        guard let sym = dlsym(dfr, "DFRElementSetControlStripPresenceForIdentifier") else { return }
        unsafeBitCast(sym, to: PresenceFn.self)(id.rawValue as NSString, present)
    }

    static func showCloseBox(_ show: Bool) {
        guard let sym = dlsym(dfr, "DFRSystemModalShowsCloseBoxWhenFrontMost") else { return }
        unsafeBitCast(sym, to: CloseBoxFn.self)(show)
    }

    static func addTrayItem(_ item: NSTouchBarItem) {
        callClass(NSTouchBarItem.self, "addSystemTrayItem:", item)
    }

    static func removeTrayItem(_ item: NSTouchBarItem) {
        callClass(NSTouchBarItem.self, "removeSystemTrayItem:", item)
    }

    /// Shows `bar` across the whole Touch Bar, over the app's items and the Control Strip.
    static func present(_ bar: NSTouchBar, tray: NSTouchBarItem.Identifier) {
        let sel = NSSelectorFromString("presentSystemModalTouchBar:placement:systemTrayItemIdentifier:")
        if let method = class_getClassMethod(NSTouchBar.self, sel) {
            unsafeBitCast(method_getImplementation(method), to: PresentFn.self)(NSTouchBar.self, sel, bar, 1, tray.rawValue as NSString)
            return
        }
        // macOS 10.13 and older named it "function bar".
        let old = NSSelectorFromString("presentSystemModalFunctionBar:placement:systemTrayItemIdentifier:")
        if let method = class_getClassMethod(NSTouchBar.self, old) {
            unsafeBitCast(method_getImplementation(method), to: PresentFn.self)(NSTouchBar.self, old, bar, 1, tray.rawValue as NSString)
        }
    }

    /// Puts the bar away, back to the Control Strip.
    static func minimize(_ bar: NSTouchBar) {
        if (NSTouchBar.self as AnyObject).responds(to: NSSelectorFromString("minimizeSystemModalTouchBar:")) {
            callClass(NSTouchBar.self, "minimizeSystemModalTouchBar:", bar)
        } else {
            callClass(NSTouchBar.self, "dismissSystemModalTouchBar:", bar)
        }
    }

    private static func callClass(_ cls: AnyClass, _ name: String, _ arg: AnyObject) {
        let sel = NSSelectorFromString(name)
        let target = cls as AnyObject
        guard target.responds(to: sel) else { log("missing \(name)"); return }
        _ = target.perform(sel, with: arg)
    }
}

// MARK: - Muxy data

struct ActivitySnapshot: Decodable {
    struct Row: Decodable {
        let session: String
        let project: String
        let provider: String?
        let state: String
    }
    struct Event: Decodable {
        let session: String?
        let timestamp: Double?
        let kind: String
        let read: Bool?
    }
    let agents: [Row]
    let events: [Event]?
}

struct ProjectRow: Decodable {
    let id: String
    let name: String
    let parent_id: String?
    let color: String?
    let icon: String?
}

/// The desktop app's saved window state, read for terminal titles and for the
/// order you last used terminals in. Muxy offers neither by session anywhere
/// else: the server knows sessions but not titles or focus, and the extension
/// API's panes don't name their session. Every field is optional, so a format
/// change only costs the titles and the order.
struct DesktopState: Decodable {
    struct Project: Decodable { let tabs: [Tab]? }
    struct Tab: Decodable {
        let custom_title: String?
        let panes: [Pane]?
    }
    struct Pane: Decodable {
        let id: String?
        let title: String?
        let content: Content?
    }
    struct Content: Decodable {
        let type: String?
        let session: UInt64?
    }
    struct Window: Decodable {
        let active_pane: String?
        let focus_history: [String]?   // pane IDs, oldest first
    }
    let projects: [Project]?
    let window: Window?
}

/// Reads terminal titles and last use by session ID. Titles come from two files,
/// each read again only when it changes:
/// - titles.json beside the helper, which the background script writes from
///   the app's `tab.updated` events: live titles by pane ID.
/// - The app's desktop-state.json, which maps panes to sessions and has the
///   focus history, plus titles as they were when the app last saved it. The
///   app saves it on layout changes, not on title changes, so its titles can be
///   minutes old.
final class DesktopStateReader {
    private let url: URL?
    private let liveURL: URL
    private var modified: Date?
    private var liveModified: Date?

    private var sessionOfPane: [String: String] = [:]
    private var savedTitles: [String: String] = [:]   // by session
    private var liveTitles: [String: String] = [:]    // by pane, as the app shows them

    private(set) var titles: [String: String] = [:]   // by session
    /// Higher is more recently focused; sessions not in the app's focus history are missing.
    private(set) var recency: [String: Int] = [:]

    init(liveTitles: URL) {
        liveURL = liveTitles
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let preferred = support.appendingPathComponent("Muxy 2/desktop-state.json")
        if FileManager.default.fileExists(atPath: preferred.path) {
            url = preferred
        } else {
            let folders = (try? FileManager.default.contentsOfDirectory(atPath: support.path)) ?? []
            url = folders.filter { $0.hasPrefix("Muxy") }.sorted().reversed()
                .map { support.appendingPathComponent("\($0)/desktop-state.json") }
                .first { FileManager.default.fileExists(atPath: $0.path) }
        }
        if url == nil { log("no desktop-state.json found; agents are named after their projects") }
    }

    /// Uses stat: URL resource values are cached on the URL object and, off the
    /// main run loop, never refreshed.
    private func changed(_ url: URL, since last: inout Date?) -> Bool {
        var info = stat()
        let date: Date? = stat(url.path, &info) == 0
            ? Date(timeIntervalSince1970: TimeInterval(info.st_mtimespec.tv_sec) + TimeInterval(info.st_mtimespec.tv_nsec) / 1e9)
            : nil
        guard date != last else { return false }
        last = date
        return date != nil
    }

    func refresh() {
        var dirty = false
        if let url, changed(url, since: &modified) {
            readDesktopState(url)
            dirty = true
        }
        if changed(liveURL, since: &liveModified) {
            if let data = try? Data(contentsOf: liveURL),
               let live = try? JSONDecoder().decode([String: String].self, from: data) {
                liveTitles = live
            }
            dirty = true
        }
        guard dirty else { return }
        var merged = savedTitles
        for (pane, raw) in liveTitles {
            if let session = sessionOfPane[pane], let title = cleanTitle(raw) { merged[session] = title }
        }
        titles = merged
    }

    private func readDesktopState(_ url: URL) {
        guard let data = try? Data(contentsOf: url),
              let state = try? JSONDecoder().decode(DesktopState.self, from: data) else {
            log("couldn't read terminal titles and order from \(url.path)")
            return
        }
        var saved: [String: String] = [:]
        var panes: [String: String] = [:]
        for tab in (state.projects ?? []).flatMap({ $0.tabs ?? [] }) {
            for pane in tab.panes ?? [] {
                guard pane.content?.type == "terminal", let session = pane.content?.session else { continue }
                if let id = pane.id { panes[id] = String(session) }
                // A tab the user renamed wins, when it holds one terminal.
                let custom = (tab.panes?.count == 1) ? tab.custom_title : nil
                if let title = cleanTitle(custom) ?? cleanTitle(pane.title) { saved[String(session)] = title }
            }
        }
        sessionOfPane = panes
        savedTitles = saved

        var history = state.window?.focus_history ?? []
        if let active = state.window?.active_pane { history.append(active) }
        var order: [String: Int] = [:]
        for (i, pane) in history.enumerated() {
            if let session = panes[pane] { order[session] = i + 1 }
        }
        recency = order
    }
}

/// Drops spinner and status glyphs agents put before their titles, and titles
/// that only name the program.
func cleanTitle(_ raw: String?) -> String? {
    guard var title = raw else { return nil }
    while let first = title.unicodeScalars.first,
          !(CharacterSet.alphanumerics.contains(first) || "~/.([\"'".unicodeScalars.contains(first)) {
        title.unicodeScalars.removeFirst()
    }
    title = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let generic: Set<String> = ["", "zsh", "bash", "fish", "sh", "-zsh", "login", "claude", "claude code", "codex",
                                "gemini", "opencode", "cursor-agent", "terminal", "node", "python", "python3"]
    return generic.contains(title.lowercased()) ? nil : title
}

struct ExtensionStatus: Decodable {
    let enabled: Bool
}

enum Status: Int, Comparable {
    case needsYou = 0, done, working, idle
    static func < (a: Status, b: Status) -> Bool { a.rawValue < b.rawValue }

    var symbol: String {
        switch self {
        case .needsYou: return "exclamationmark.bubble.fill"
        case .done: return "checkmark"
        case .working: return "bolt.fill"
        case .idle: return "moon.zzz.fill"
        }
    }

    var color: NSColor {
        switch self {
        case .needsYou: return .white
        case .done: return .systemBlue
        case .working: return .systemGreen
        case .idle: return .secondaryLabelColor
        }
    }
}

struct Agent: Equatable {
    let session: String
    let projectID: String    // top-level project; worktrees fold into their parent
    let name: String
    let provider: String
    let status: Status
    let recency: Int         // higher is more recently used in Muxy; 0 if not recently
}

struct ProjectInfo: Equatable {
    let id: String
    let name: String
    let color: NSColor?
    let symbol: String?
}

final class Muxy {
    private let cli: String
    init(cli: String) { self.cli = cli }

    /// Runs the muxy CLI and returns its standard output, or nil if it failed.
    func run(_ args: [String], timeout: TimeInterval = 8) -> Data? {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: cli)
        process.arguments = args
        let out = Pipe()
        process.standardOutput = out
        process.standardError = FileHandle.nullDevice
        process.standardInput = FileHandle.nullDevice
        do { try process.run() } catch {
            log("can't run \(cli): \(error.localizedDescription)")
            return nil
        }
        let killer = DispatchWorkItem { if process.isRunning { process.terminate() } }
        DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: killer)
        let data = out.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        killer.cancel()
        guard process.terminationStatus == 0 else { return nil }
        return data
    }

    func activity() -> ActivitySnapshot? {
        guard let data = run(["activity", "list", "--json"]) else { return nil }
        return try? JSONDecoder().decode(ActivitySnapshot.self, from: data)
    }

    func projects() -> [ProjectRow]? {
        guard let data = run(["project", "list", "--json"]) else { return nil }
        return try? JSONDecoder().decode([ProjectRow].self, from: data)
    }

    /// nil when the app couldn't be asked; only call it while Muxy is running,
    /// because extension commands start the app.
    func extensionEnabled(_ id: String) -> Bool? {
        guard let data = run(["extension", "status", id, "--json"], timeout: 15) else { return nil }
        return (try? JSONDecoder().decode(ExtensionStatus.self, from: data))?.enabled
    }

    func show(session: String) {
        _ = run(["session", "show", session])
    }
}

func color(hex: String?) -> NSColor? {
    guard var s = hex?.trimmingCharacters(in: .whitespaces), s.hasPrefix("#") else { return nil }
    s.removeFirst()
    guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
    return NSColor(srgbRed: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255,
                   blue: CGFloat(v & 0xff) / 255, alpha: 1)
}

/// Turns the CLI's rows into agents, the one you used last first.
func buildAgents(_ snap: ActivitySnapshot, projects: [String: ProjectRow],
                 titles: [String: String], recency: [String: Int]) -> [Agent] {
    // The newest unread event of each session.
    var unread: [String: ActivitySnapshot.Event] = [:]
    for event in snap.events ?? [] where event.read == false {
        guard let session = event.session else { continue }
        if let have = unread[session], (have.timestamp ?? 0) >= (event.timestamp ?? 0) { continue }
        unread[session] = event
    }

    let providers = Set(snap.agents.compactMap { $0.provider?.lowercased() })
    func top(_ id: String) -> String {
        var current = id
        var hops = 0
        while let parent = projects[current]?.parent_id, hops < 8 { current = parent; hops += 1 }
        return current
    }
    func baseName(_ projectID: String) -> String {
        guard let row = projects[projectID] else { return "Terminal" }
        if let parent = row.parent_id, let parentRow = projects[parent] {
            let leaf = row.name.split(separator: "/").last.map(String.init) ?? row.name
            return "\(parentRow.name)·\(leaf)"
        }
        return row.name
    }

    // An agent is named after its terminal's title, or else its project. Agents
    // sharing a name are numbered in the order their sessions were made.
    let ordered = snap.agents.sorted { (UInt64($0.session) ?? 0) < (UInt64($1.session) ?? 0) }
    var seen: [String: Int] = [:]
    var agents: [Agent] = []
    for row in ordered {
        let base = titles[row.session] ?? baseName(row.project)
        let n = (seen[base] ?? 0) + 1
        seen[base] = n
        var name = n > 1 ? "\(base) \(n)" : base
        let provider = row.provider ?? "agent"
        if providers.count > 1 { name += " · \(provider.lowercased())" }

        let state = row.state.lowercased()
        let event = unread[row.session]
        let status: Status
        if ["blocked", "waiting", "attention", "input"].contains(state) {
            status = .needsYou
        } else if state == "working" {
            status = .working
        } else if event?.kind == "Attention" {
            status = .needsYou
        } else if event?.kind == "Completed" {
            status = .done
        } else {
            status = .idle
        }
        agents.append(Agent(session: row.session, projectID: top(row.project), name: name,
                            provider: provider, status: status, recency: recency[row.session] ?? 0))
    }
    // Last used first, as Muxy's focus history has it; agents you haven't
    // focused lately follow, newest session first.
    return agents.sorted {
        if $0.recency != $1.recency { return $0.recency > $1.recency }
        return (UInt64($0.session) ?? 0) > (UInt64($1.session) ?? 0)
    }
}

// MARK: - Drawing helpers

/// An SF Symbol in one colour. It's drawn plain and tinted afterwards: a
/// single palette colour would also fill the cut-outs of symbols like
/// exclamationmark.bubble.fill.
func symbol(_ name: String, size: CGFloat, weight: NSFont.Weight = .semibold, color: NSColor) -> NSImage? {
    let config = NSImage.SymbolConfiguration(pointSize: size, weight: weight)
    guard let base = NSImage(systemSymbolName: name, accessibilityDescription: nil)?.withSymbolConfiguration(config) else {
        return nil
    }
    return NSImage(size: base.size, flipped: false) { rect in
        base.draw(in: rect)
        color.set()
        rect.fill(using: .sourceAtop)
        return true
    }
}

func attachment(_ image: NSImage?, font: NSFont) -> NSAttributedString {
    guard let image else { return NSAttributedString() }
    let a = NSTextAttachment()
    a.image = image
    // Center the glyph on the text's cap height.
    let y = (font.capHeight - image.size.height) / 2
    a.bounds = CGRect(x: 0, y: y, width: image.size.width, height: image.size.height)
    return NSAttributedString(attachment: a)
}

func text(_ s: String, font: NSFont, color: NSColor) -> NSAttributedString {
    NSAttributedString(string: s, attributes: [.font: font, .foregroundColor: color])
}

// MARK: - Touch Bar

extension NSTouchBarItem.Identifier {
    static let tray = NSTouchBarItem.Identifier("app.muxy.touchbar.tray")
    static let close = NSTouchBarItem.Identifier("app.muxy.touchbar.close")
    static let mode = NSTouchBarItem.Identifier("app.muxy.touchbar.mode")
    static let list = NSTouchBarItem.Identifier("app.muxy.touchbar.list")
}

enum Mode: Int { case agents = 0, projects = 1 }

/// A button that remembers which session it opens.
final class SessionButton: NSButton {
    var session = ""
}

final class Controller: NSObject, NSTouchBarDelegate {
    private let muxy: Muxy
    private let queue = DispatchQueue(label: "muxy-touchbar.poll")
    private let desktopState = DesktopStateReader(   // used on `queue` only
        liveTitles: URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent().appendingPathComponent("titles.json"))
    private var polling = false

    private var projectRows: [String: ProjectRow] = [:]
    private var projectsFetchedAt = Date.distantPast
    private var agents: [Agent] = []
    private var lastSignature = ""
    private var loaded = false
    private var knownNeedsYou: Set<String> = []

    private let trayItem = NSCustomTouchBarItem(identifier: .tray)
    private let trayButton = NSButton(title: "", target: nil, action: nil)
    private let bar = NSTouchBar()
    private let stack = NSStackView()
    private let scroll = NSScrollView()
    private let modeControl = NSSegmentedControl()
    private var mode = Mode(rawValue: preferences.integer(forKey: "mode")) ?? .agents
    private var expanded = false
    private var collapseTimer: Timer?

    init(muxy: Muxy) {
        self.muxy = muxy
        super.init()
    }

    func start() {
        guard SystemBar.available else {
            log("This Mac's Touch Bar API isn't available; nothing to show.")
            return
        }
        SystemBar.showCloseBox(false)

        trayButton.target = self
        trayButton.action = #selector(trayTapped)
        trayItem.view = trayButton
        trayItem.customizationLabel = "Muxy Agents"
        SystemBar.addTrayItem(trayItem)
        SystemBar.setPresence(.tray, true)

        bar.delegate = self
        bar.defaultItemIdentifiers = [.close, .mode, .list]

        stack.orientation = .horizontal
        stack.spacing = 8
        stack.edgeInsets = NSEdgeInsets(top: 0, left: 0, bottom: 0, right: 8)
        stack.translatesAutoresizingMaskIntoConstraints = false
        let document = FlippedView()
        document.translatesAutoresizingMaskIntoConstraints = false
        document.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: document.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: document.trailingAnchor),
            stack.topAnchor.constraint(equalTo: document.topAnchor),
            stack.bottomAnchor.constraint(equalTo: document.bottomAnchor),
        ])
        scroll.documentView = document
        scroll.hasHorizontalScroller = false
        scroll.hasVerticalScroller = false
        scroll.drawsBackground = false
        scroll.horizontalScrollElasticity = .allowed
        scroll.verticalScrollElasticity = .none
        document.heightAnchor.constraint(equalTo: scroll.contentView.heightAnchor).isActive = true
        scroll.contentView.postsBoundsChangedNotifications = true
        NotificationCenter.default.addObserver(self, selector: #selector(userTouched),
                                               name: NSView.boundsDidChangeNotification, object: scroll.contentView)

        modeControl.segmentCount = 2
        modeControl.setImage(symbol("terminal.fill", size: 14, color: .white), forSegment: 0)
        modeControl.setImage(symbol("folder.fill", size: 14, color: .white), forSegment: 1)
        modeControl.trackingMode = .selectOne
        modeControl.selectedSegment = mode.rawValue
        modeControl.target = self
        modeControl.action = #selector(modeChanged)

        renderTray()
        poll()
        Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.poll() }
        log("started: \(options)")
    }

    func stop() {
        if expanded { SystemBar.minimize(bar) }
        SystemBar.setPresence(.tray, false)
        SystemBar.removeTrayItem(trayItem)
    }

    // MARK: Polling

    private func poll() {
        guard !polling else { return }
        polling = true
        let refreshProjects = Date().timeIntervalSince(projectsFetchedAt) > 10
        let known = projectRows
        queue.async { [weak self] in
            guard let self else { return }
            var rows = known
            var fetched = false
            let snap = self.muxy.activity()
            let unknown = snap?.agents.contains { known[$0.project] == nil } ?? false
            if refreshProjects || unknown, let list = self.muxy.projects() {
                rows = Dictionary(list.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
                fetched = true
            }
            self.desktopState.refresh()
            let titles = self.desktopState.titles, recency = self.desktopState.recency
            let agents = snap.map { buildAgents($0, projects: rows, titles: titles, recency: recency) }
            DispatchQueue.main.async {
                self.polling = false
                if fetched { self.projectRows = rows; self.projectsFetchedAt = Date() }
                guard let agents else { return }
                self.update(agents)
            }
        }
    }

    private func update(_ agents: [Agent]) {
        let needsYou = Set(agents.filter { $0.status == .needsYou }.map(\.session))
        let fresh = needsYou.subtracting(knownNeedsYou)
        knownNeedsYou = needsYou

        let signature = agents.map { "\($0.session)|\($0.name)|\($0.status.rawValue)|\($0.projectID)" }.joined(separator: ",")
            + projectRows.values.map { "\($0.id)\($0.name)\($0.color ?? "")\($0.icon ?? "")" }.sorted().joined()
        let changed = signature != lastSignature
        lastSignature = signature
        self.agents = agents

        if changed {
            renderTray()
            if expanded { renderList() }
        }
        if loaded, options.popOnAttention, !fresh.isEmpty, !expanded {
            log("needs you: \(fresh.sorted().joined(separator: ", "))")
            expand(collapseAfter: min(options.collapseAfter, 6))
        }
        loaded = true
    }

    // MARK: Control Strip item

    private func renderTray() {
        let count = { (s: Status) in self.agents.filter { $0.status == s }.count }
        let needs = count(.needsYou), working = count(.working), done = count(.done), idle = count(.idle)

        var parts: [(Status, Int)] = []
        if needs > 0 { parts.append((.needsYou, needs)) }
        if working > 0 { parts.append((.working, working)) }
        if done > 0 { parts.append((.done, done)) }
        if parts.isEmpty, idle > 0 { parts.append((.idle, idle)) }
        parts = Array(parts.prefix(2))   // The Control Strip slot is about 64 points wide.

        trayButton.image = trayImage(parts, onOrange: needs > 0)
        trayButton.imagePosition = .imageOnly
        trayButton.title = ""
        trayButton.bezelColor = needs > 0 ? .systemOrange : nil

        var summary: [String] = []
        if needs > 0 { summary.append("\(needs) need\(needs == 1 ? "s" : "") you") }
        if working > 0 { summary.append("\(working) working") }
        if done > 0 { summary.append("\(done) finished") }
        if idle > 0 { summary.append("\(idle) idle") }
        trayButton.toolTip = summary.isEmpty ? "No agents" : summary.joined(separator: ", ")
        trayButton.setAccessibilityLabel("Muxy agents: " + (trayButton.toolTip ?? ""))
    }

    /// Draws the Control Strip item as one image, so the button's padding can't truncate it.
    private func trayImage(_ parts: [(Status, Int)], onOrange: Bool) -> NSImage {
        let font = NSFont.monospacedDigitSystemFont(ofSize: parts.count > 1 ? 13 : 15, weight: .semibold)
        let line = NSMutableAttributedString()
        if parts.isEmpty {
            line.append(attachment(symbol("terminal", size: 14, color: .secondaryLabelColor), font: font))
        }
        for (i, (status, n)) in parts.enumerated() {
            if i > 0 { line.append(text("  ", font: NSFont.systemFont(ofSize: 6), color: .white)) }
            let tint: NSColor = onOrange ? .white : status.color
            let numberColor: NSColor = onOrange ? .white : (status == .idle ? .secondaryLabelColor : .white)
            line.append(attachment(symbol(status.symbol, size: parts.count > 1 ? 11 : 13, color: tint), font: font))
            line.append(text(n > 99 ? "99+" : "\(n)", font: font, color: numberColor))
        }
        let size = line.size()
        let width = min(ceil(size.width), 52), height: CGFloat = 22
        let image = NSImage(size: NSSize(width: width, height: height), flipped: false) { rect in
            line.draw(at: NSPoint(x: (rect.width - size.width) / 2, y: (rect.height - size.height) / 2))
            return true
        }
        return image
    }

    // MARK: Full bar

    func touchBar(_ touchBar: NSTouchBar, makeItemForIdentifier id: NSTouchBarItem.Identifier) -> NSTouchBarItem? {
        let item = NSCustomTouchBarItem(identifier: id)
        switch id {
        case .close:
            let b = NSButton(image: symbol("xmark", size: 14, color: .white)!, target: self, action: #selector(collapseTapped))
            b.setAccessibilityLabel("Close")
            item.view = b
        case .mode:
            item.view = modeControl
        case .list:
            item.view = scroll
        default:
            return nil
        }
        return item
    }

    private func renderList() {
        stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        let views = mode == .agents ? agentButtons() : projectButtons()
        if views.isEmpty {
            let label = NSTextField(labelWithString: mode == .agents ? "No agents running in Muxy" : "No projects with agents")
            label.textColor = .secondaryLabelColor
            stack.addArrangedSubview(label)
        } else {
            views.forEach { stack.addArrangedSubview($0) }
        }
    }

    private func project(_ id: String) -> ProjectInfo {
        let row = projectRows[id]
        var sym: String? = nil
        if let icon = row?.icon, icon.hasPrefix("sf:") { sym = String(icon.dropFirst(3)) }
        return ProjectInfo(id: id, name: row?.name ?? "Terminal", color: color(hex: row?.color), symbol: sym)
    }

    private func projectGlyph(_ p: ProjectInfo, font: NSFont, muted: Bool) -> NSAttributedString {
        let tint = (p.color ?? .systemGray).withAlphaComponent(muted ? 0.55 : 1)
        let image = p.symbol.flatMap { symbol($0, size: 12, color: tint) } ?? symbol("circle.fill", size: 8, color: tint)
        return attachment(image, font: font)
    }

    private func makeButton(session: String, title: NSAttributedString, status: Status, label: String) -> SessionButton {
        let b = SessionButton(title: "", target: self, action: #selector(sessionTapped(_:)))
        b.session = session
        b.attributedTitle = title
        b.bezelColor = status == .needsYou ? .systemOrange : nil
        b.setAccessibilityLabel(label)
        b.lineBreakMode = .byTruncatingTail
        b.widthAnchor.constraint(lessThanOrEqualToConstant: 220).isActive = true
        b.setContentCompressionResistancePriority(.required, for: .horizontal)
        return b
    }

    private func agentButtons() -> [NSView] {
        let font = NSFont.systemFont(ofSize: 15, weight: .medium)
        return agents.filter { options.showIdle || $0.status != .idle }.map { agent in
            let muted = agent.status == .idle
            let title = NSMutableAttributedString()
            title.append(projectGlyph(project(agent.projectID), font: font, muted: muted))
            title.append(text(" \(agent.name)", font: font, color: muted ? .secondaryLabelColor : .white))
            if agent.status != .idle {
                title.append(text(" ", font: font, color: .white))
                title.append(attachment(symbol(agent.status.symbol, size: 13, color: agent.status.color), font: font))
            }
            let state = ["needs you", "finished", "working", "idle"][agent.status.rawValue]
            return makeButton(session: agent.session, title: title, status: agent.status, label: "\(agent.name), \(state)")
        }
    }

    private func projectButtons() -> [NSView] {
        let font = NSFont.systemFont(ofSize: 15, weight: .medium)
        let small = NSFont.monospacedDigitSystemFont(ofSize: 13, weight: .semibold)
        // `agents` is last used first, so projects come in the order you used them.
        var order: [String] = []
        var groups: [String: [Agent]] = [:]
        for agent in agents {
            if groups[agent.projectID] == nil { order.append(agent.projectID) }
            groups[agent.projectID, default: []].append(agent)
        }
        return order.compactMap { id in
            guard let group = groups[id], let recent = group.first else { return nil }
            // A tap opens an agent that needs you, or else the one used last.
            let urgent = group.min { $0.status < $1.status } ?? recent
            let target = urgent.status == .needsYou ? urgent : recent
            if !options.showIdle, urgent.status == .idle { return nil }
            let info = project(id)
            let muted = urgent.status == .idle
            let title = NSMutableAttributedString()
            title.append(projectGlyph(info, font: font, muted: muted))
            title.append(text(" \(info.name)", font: font, color: muted ? .secondaryLabelColor : .white))
            for status in [Status.needsYou, .working, .done] {
                let n = group.filter { $0.status == status }.count
                guard n > 0 else { continue }
                title.append(text("  ", font: small, color: .white))
                title.append(attachment(symbol(status.symbol, size: 12, color: status.color), font: small))
                title.append(text("\u{2009}\(n)", font: small, color: .white))
            }
            if group.allSatisfy({ $0.status == .idle }) {
                title.append(text("  \(group.count)", font: small, color: .secondaryLabelColor))
            }
            let label = "\(info.name), \(group.count) agent\(group.count == 1 ? "" : "s")"
            return makeButton(session: target.session, title: title, status: urgent.status, label: label)
        }
    }

    // MARK: Showing and hiding

    func expand(collapseAfter: TimeInterval = options.collapseAfter) {
        renderList()
        if !expanded {
            SystemBar.present(bar, tray: .tray)
            expanded = true
            scroll.contentView.scroll(to: .zero)
        }
        scheduleCollapse(collapseAfter)
    }

    func collapse() {
        collapseTimer?.invalidate()
        guard expanded else { return }
        expanded = false
        SystemBar.minimize(bar)
        // Some macOS versions drop the item when the bar goes away; put it back.
        SystemBar.setPresence(.tray, true)
    }

    private func scheduleCollapse(_ after: TimeInterval = options.collapseAfter) {
        collapseTimer?.invalidate()
        collapseTimer = Timer.scheduledTimer(withTimeInterval: after, repeats: false) { [weak self] _ in self?.collapse() }
    }

    @objc private func trayTapped() { expanded ? collapse() : expand() }
    @objc private func collapseTapped() { collapse() }
    @objc private func userTouched() { if expanded { scheduleCollapse() } }

    @objc private func modeChanged() {
        mode = Mode(rawValue: modeControl.selectedSegment) ?? .agents
        preferences.set(mode.rawValue, forKey: "mode")
        renderList()
        scroll.contentView.scroll(to: .zero)
        scheduleCollapse()
    }

    @objc private func sessionTapped(_ sender: SessionButton) {
        let session = sender.session
        log("open session \(session)")
        collapse()
        queue.async { [muxy] in
            muxy.show(session: session)
            DispatchQueue.main.async { bringMuxyForward() }
        }
    }
}

final class FlippedView: NSView {
    override var isFlipped: Bool { true }
}

func muxyRunning() -> Bool {
    !NSRunningApplication.runningApplications(withBundleIdentifier: muxyBundleID).isEmpty
}

func bringMuxyForward() {
    guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: muxyBundleID) else { return }
    let config = NSWorkspace.OpenConfiguration()
    config.activates = true
    config.addsToRecentItems = false
    NSWorkspace.shared.openApplication(at: url, configuration: config) { _, error in
        if let error { log("can't bring Muxy forward: \(error.localizedDescription)") }
    }
}

// MARK: - Main

// Leave the launch script's session: Muxy ends the script's process group when
// the script exits, and a hangup must not stop the helper either.
setsid()
signal(SIGHUP, SIG_IGN)
if let ready = options.readyFile {
    try? "\(getpid())\n".write(toFile: ready, atomically: true, encoding: .utf8)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)

let muxy = Muxy(cli: options.cli)
let controller = Controller(muxy: muxy)

func quit(_ reason: String) -> Never {
    log("quitting: \(reason)")
    controller.stop()
    exit(0)
}

var signalSources: [DispatchSourceSignal] = []
for sig in [SIGTERM, SIGINT] {
    signal(sig, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
    source.setEventHandler { quit("signal \(sig)") }
    source.resume()
    signalSources.append(source)
}
signal(SIGUSR1, SIG_IGN)
let expandSource = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)
expandSource.setEventHandler { controller.expand() }
expandSource.resume()

NSWorkspace.shared.notificationCenter.addObserver(
    forName: NSWorkspace.didTerminateApplicationNotification, object: nil, queue: .main
) { note in
    let quitting = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
    if quitting?.bundleIdentifier == muxyBundleID { quit("Muxy quit") }
}

// Stop when the extension is turned off or removed. Ask only while Muxy runs:
// extension commands would start the app otherwise.
var statusFailures = 0
Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { _ in
    guard muxyRunning() else { quit("Muxy isn't running") }
    DispatchQueue.global().async {
        let enabled = muxy.extensionEnabled(options.extensionID)
        DispatchQueue.main.async {
            switch enabled {
            case .some(true): statusFailures = 0
            case .some(false): quit("extension disabled")
            case .none:
                statusFailures += 1
                if statusFailures >= 4 { quit("extension not found") }
            }
        }
    }
}

DispatchQueue.main.async { controller.start() }
app.run()
