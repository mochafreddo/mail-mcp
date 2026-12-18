import Foundation

@main
struct Smoke {
  static func main() {
    let input = #"{"username":"test@example.invalid","password":"synthetic","profile":{"username":"test@example.invalid","uidValidity":"777","startBoundary":{"date":null,"utc":null,"timeZone":"UTC"}}}"# + "\n"
    do {
      _ = try runNode(resources:CommandLine.arguments[1],arguments:[],envelope:Data(input.utf8))
    } catch { exit(1) }
  }
}
