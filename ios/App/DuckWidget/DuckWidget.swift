import SwiftUI
import WidgetKit

// 덕친소 멤버십 위젯 (2×2 · 4×2 · 잠금 화면). 설계: docs/멤버십_위젯_설계.md
// 글자 규칙은 src/lib/widgetSnapshot.ts 와 같다: '3일 남음', '12월 14일 일요일', '오후 8시' (특수문자 없이)
// 앱이 App Group 에 쓴 스냅샷만 읽는다. 서버·로그인 토큰에는 닿지 않는다

private let appGroup = "group.com.duckchinso.app"
private let weekdays = ["일", "월", "화", "수", "목", "금", "토"]

private var kst: Calendar = {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "Asia/Seoul")!
    return c
}()

// MARK: - 스냅샷

struct Snapshot: Decodable {
    struct Ticket: Decodable { let id: String; let title: String; let at: String }
    struct Concert: Decodable { let id: String; let title: String; let color: String; let days: [String] }
    let state: String
    let memberUntil: String?
    let ticketOpens: [Ticket]
    let concerts: [Concert]
}

func loadSnapshot() -> Snapshot? {
    guard let json = UserDefaults(suiteName: appGroup)?.string(forKey: "snapshot"),
          let data = json.data(using: .utf8) else { return nil }
    return try? JSONDecoder().decode(Snapshot.self, from: data)
}

// ISO 8601 (소수점 초 있을 때·없을 때 둘 다)
private func parseISO(_ s: String) -> Date? {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let d = f.date(from: s) { return d }
    f.formatOptions = [.withInternetDateTime]
    return f.date(from: s)
}

private func dayDate(_ key: String) -> Date? {
    let f = DateFormatter()
    f.calendar = kst
    f.timeZone = kst.timeZone
    f.locale = Locale(identifier: "en_US_POSIX")
    f.dateFormat = "yyyy-MM-dd"
    return f.date(from: key)
}

// MARK: - 글자 규칙

func remainingText(_ n: Int) -> String {
    if n == 0 { return "오늘" }
    if n == 1 { return "내일" }
    return "\(n)일 남음"
}

func shortDayText(_ d: Date) -> String {
    "\(kst.component(.month, from: d))월 \(kst.component(.day, from: d))일"
}

func longDayText(_ d: Date) -> String {
    shortDayText(d) + " " + weekdays[kst.component(.weekday, from: d) - 1] + "요일"
}

func timeText(_ d: Date) -> String {
    let h = kst.component(.hour, from: d)
    let m = kst.component(.minute, from: d)
    let ampm = h < 12 ? "오전" : "오후"
    let h12 = h % 12 == 0 ? 12 : h % 12
    return m == 0 ? "\(ampm) \(h12)시" : "\(ampm) \(h12)시 \(m)분"
}

// 기준 날 → 목표 날까지 남은 날 수 (KST)
func daysUntil(_ from: Date, _ to: Date) -> Int {
    kst.dateComponents([.day], from: kst.startOfDay(for: from), to: kst.startOfDay(for: to)).day ?? 0
}

// MARK: - 화면에 그릴 내용 (위젯 항목 한 번 계산)

struct Card {
    var head: String
    var big: String?
    var name: String?
    var date: String?
    var body: String?
    var routeId: String?      // 누르면 열 공연
    var tickets: [(label: String, value: String, name: String)] = []
    var rows: [(color: String, days: String, name: String, date: String)] = []
}

func makeCard(_ s: Snapshot?, now: Date, medium: Bool) -> Card {
    guard let s = s, s.state == "member" else {
        return Card(head: "덕친소", body: (s?.state == "locked") ? "멤버십 회원 전용 위젯이에요" : "덕친소에 로그인하면 볼 수 있어요")
    }
    if let until = s.memberUntil.flatMap(parseISO), now > until {
        return Card(head: "덕친소", body: "멤버십 회원 전용 위젯이에요")
    }
    let today = kst.startOfDay(for: now)
    // 예매 오픈 (지금 이후만). 작은 위젯은 2일 안, 중간 위젯은 전부
    let tickets: [(Date, Snapshot.Ticket)] = s.ticketOpens.compactMap { t in
        guard let at = parseISO(t.at), at > now else { return nil }
        return (at, t)
    }.sorted { $0.0 < $1.0 }
    let upcoming = tickets.filter { medium || daysUntil(today, $0.0) <= 1 }
    // 공연: 오늘 이후 가장 가까운 날
    let concerts: [(Date, Snapshot.Concert)] = s.concerts.compactMap { c in
        let next = c.days.compactMap(dayDate).filter { $0 >= today }.min()
        return next.map { ($0, c) }
    }.sorted { $0.0 < $1.0 }

    if medium {
        var card = Card(head: "다가오는 공연", body: nil)
        if let first = upcoming.first {
            card.tickets = [("예매 오픈", remainingText(daysUntil(today, first.0)) + " " + timeText(first.0), first.1.title)]
        }
        card.rows = concerts.prefix(3).map { pair in (pair.1.color, remainingText(daysUntil(today, pair.0)), pair.1.title, shortDayText(pair.0)) }
        return card
    }
    if let first = upcoming.first {
        let at = first.0, t = first.1
        return Card(head: "예매 오픈", big: remainingText(daysUntil(today, at)) + " " + timeText(at), name: t.title,
                    date: longDayText(at), routeId: t.id)
    }
    if let first = concerts.first {
        let d = first.0, c = first.1
        return Card(head: "다음 공연", big: remainingText(daysUntil(today, d)), name: c.title, date: longDayText(d), routeId: c.id)
    }
    return Card(head: "덕친소", big: nil, name: "다가오는 관심 공연이 없어요", date: "눌러서 공연 둘러보기")
}

// MARK: - 색 (앱 토큰과 같은 값, 밝게·어둡게)

private func adaptive(light: UInt32, dark: UInt32) -> Color {
    Color(UIColor { t in
        let v = t.userInterfaceStyle == .dark ? dark : light
        return UIColor(red: CGFloat((v >> 16) & 0xFF) / 255, green: CGFloat((v >> 8) & 0xFF) / 255, blue: CGFloat(v & 0xFF) / 255, alpha: 1)
    })
}
private let ink = adaptive(light: 0x18181A, dark: 0xF2F2F3)
private let graphite = adaptive(light: 0x6B6B72, dark: 0x9B9BA3)
private let paper = adaptive(light: 0xFFFFFF, dark: 0x121214)

// MARK: - 타임라인

struct Entry: TimelineEntry {
    let date: Date
    let snapshot: Snapshot?
}

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry { Entry(date: Date(), snapshot: nil) }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        completion(Entry(date: Date(), snapshot: loadSnapshot()))
    }

    // 자정마다 날 수를 다시 셈, 예매 오픈 시각·구독 만료 시각에도 한 번씩
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        let now = Date()
        let snap = loadSnapshot()
        let midnight = kst.nextDate(after: now, matching: DateComponents(hour: 0, minute: 0, second: 0), matchingPolicy: .nextTime) ?? now.addingTimeInterval(3600)
        var dates: [Date] = [now]
        dates += (snap?.ticketOpens ?? []).compactMap { parseISO($0.at) }.filter { $0 > now }
        if let until = snap?.memberUntil.flatMap(parseISO), until > now { dates.append(until) }
        let entries = dates.sorted().filter { $0 <= midnight }.map { Entry(date: $0, snapshot: snap) }
        completion(Timeline(entries: entries, policy: .after(midnight)))
    }
}

// MARK: - 화면

struct SmallView: View {
    let entry: Entry
    var body: some View {
        let c = makeCard(entry.snapshot, now: entry.date, medium: false)
        VStack(alignment: .leading, spacing: 4) {
            Header(text: c.head)
            if let big = c.big { Text(big).font(.system(size: 26, weight: .medium)).foregroundColor(ink).lineLimit(1).minimumScaleFactor(0.7) }
            if let body = c.body { Text(body).font(.system(size: 13)).foregroundColor(ink) }
            Spacer(minLength: 0)
            if let name = c.name { Text(name).font(.system(size: 13, weight: .semibold)).foregroundColor(ink).lineLimit(2) }
            if let date = c.date { Text(date).font(.system(size: 11)).foregroundColor(graphite).lineLimit(1) }
        }
        .padding(2)
        .widgetURL(c.routeId.flatMap { URL(string: "com.duckchinso.app://widget/concert/\($0)") } ?? URL(string: "com.duckchinso.app://widget/calendar"))
    }
}

struct MediumView: View {
    let entry: Entry
    var body: some View {
        let c = makeCard(entry.snapshot, now: entry.date, medium: true)
        VStack(alignment: .leading, spacing: 6) {
            Header(text: c.head)
            if let body = c.body {
                Text(body).font(.system(size: 13)).foregroundColor(ink)
            }
            ForEach(Array(c.tickets.enumerated()), id: \.offset) { _, t in
                HStack(spacing: 8) {
                    Text(t.label).font(.system(size: 11)).foregroundColor(graphite)
                    Text(t.value).font(.system(size: 12, weight: .semibold)).foregroundColor(ink).lineLimit(1)
                    Text(t.name).font(.system(size: 12)).foregroundColor(ink).lineLimit(1)
                }
            }
            ForEach(Array(c.rows.enumerated()), id: \.offset) { _, r in
                HStack(spacing: 8) {
                    RoundedRectangle(cornerRadius: 2).fill(Color(hex: r.color)).frame(width: 3, height: 20)
                    Text(r.days).font(.system(size: 12, weight: .semibold)).foregroundColor(ink).frame(width: 64, alignment: .leading)
                    Text(r.name).font(.system(size: 12)).foregroundColor(ink).lineLimit(1)
                    Spacer(minLength: 0)
                    Text(r.date).font(.system(size: 11)).foregroundColor(graphite)
                }
            }
            if c.rows.isEmpty && c.body == nil {
                Text("다가오는 관심 공연이 없어요").font(.system(size: 12)).foregroundColor(graphite)
            }
            Spacer(minLength: 0)
        }
        .padding(2)
        .widgetURL(URL(string: "com.duckchinso.app://widget/calendar"))
    }
}

struct LockView: View {
    let entry: Entry
    var body: some View {
        let c = makeCard(entry.snapshot, now: entry.date, medium: false)
        VStack(alignment: .leading, spacing: 2) {
            Text(c.name ?? c.body ?? "덕친소").font(.system(size: 13, weight: .semibold)).lineLimit(1)
            if let big = c.big { Text(big).font(.system(size: 11)) }
        }
        .widgetURL(c.routeId.flatMap { URL(string: "com.duckchinso.app://widget/concert/\($0)") } ?? URL(string: "com.duckchinso.app://widget/calendar"))
    }
}

struct Header: View {
    let text: String
    var body: some View {
        HStack(spacing: 5) {
            Image("WidgetGlyph") // 위젯 Asset Catalog 의 템플릿 이미지 (favicon.svg 글리프)
                .renderingMode(.template)
                .resizable()
                .frame(width: 14, height: 14)
                .foregroundColor(ink)
            Text(text).font(.system(size: 11)).foregroundColor(graphite)
        }
    }
}

extension Color {
    init(hex: String) {
        let v = UInt32(hex.dropFirst(), radix: 16) ?? 0
        self.init(red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255, blue: Double(v & 0xFF) / 255)
    }
}

// MARK: - 위젯 정의

struct SmallWidget: Widget {
    let kind = "DuckSmall"
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: Provider()) { entry in
            SmallView(entry: entry).containerBackground(paper, for: .widget)
        }
        .configurationDisplayName("덕친소 다음 공연")
        .description("다음 공연과 예매 오픈")
        .supportedFamilies([.systemSmall])
    }
}

struct MediumWidget: Widget {
    let kind = "DuckMedium"
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: Provider()) { entry in
            MediumView(entry: entry).containerBackground(paper, for: .widget)
        }
        .configurationDisplayName("덕친소 다가오는 공연")
        .description("다가오는 공연 세 개와 예매 오픈")
        .supportedFamilies([.systemMedium])
    }
}

struct LockWidget: Widget {
    let kind = "DuckLock"
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: Provider()) { entry in
            LockView(entry: entry)
        }
        .configurationDisplayName("덕친소 잠금 화면")
        .description("다음 공연까지 남은 날")
        .supportedFamilies([.accessoryRectangular])
    }
}

@main
struct DuckWidgetBundle: WidgetBundle {
    var body: some Widget {
        SmallWidget()
        MediumWidget()
        LockWidget()
    }
}
