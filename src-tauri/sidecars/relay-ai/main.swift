// relay-ai — on-device AI sidecar backed by Apple's Foundation Models.
//
// Protocol: a single JSON object on stdin, a single JSON object on stdout.
//   in:  { "op": "check" }
//        { "op": "name", "kind": "request|folder|vault", "context": "...", "existing": ["..."] }
//        { "op": "prompt", "prompt": "..." }
//   out: { "ok": true, "available": true,  "text": "..." }
//        { "ok": true, "available": false, "reason": "..." }
//        { "ok": false, "error": "..." }

import Foundation
import FoundationModels

struct Input: Decodable {
    let op: String
    let kind: String?
    let context: String?
    let prompt: String?
    /// Names of sibling items in the workspace, for stylistic consistency.
    /// The caller caps this list; it is trusted to fit the context window.
    let existing: [String]?
}

func emit(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj),
        let str = String(data: data, encoding: .utf8)
    {
        print(str)
    }
}

/// Small 3B models drift on formatting; tidy generated names deterministically.
func cleanName(_ raw: String) -> String {
    var t = (raw.split(separator: "\n").first.map(String.init) ?? raw)
        .trimmingCharacters(in: .whitespacesAndNewlines)
    if t.count >= 2, t.hasPrefix("\""), t.hasSuffix("\"") {
        t = String(t.dropFirst().dropLast())
    }
    // Drop a leading "... Name:" label the model sometimes prepends.
    if let colon = t.firstIndex(of: ":") {
        let label = t[t.startIndex..<colon].lowercased()
        if label.contains("name") && label.count < 24 {
            t = String(t[t.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
        }
    }
    // Drop a leading HTTP verb.
    let verbs: Set<String> = ["get", "post", "put", "delete", "patch", "head", "options"]
    var words = t.split(separator: " ").map(String.init)
    if let first = words.first, words.count > 1, verbs.contains(first.lowercased()) {
        words.removeFirst()
    }
    t = words.joined(separator: " ")
    // Title-case if the model SHOUTED.
    let letters = t.filter { $0.isLetter }
    if !letters.isEmpty, letters == letters.uppercased() {
        t = t.split(separator: " ")
            .map { w in String(w.prefix(1)).uppercased() + w.dropFirst().lowercased() }
            .joined(separator: " ")
    }
    return t.trimmingCharacters(in: .whitespacesAndNewlines)
}

let inputData = FileHandle.standardInput.readDataToEndOfFile()
guard let input = try? JSONDecoder().decode(Input.self, from: inputData) else {
    emit(["ok": false, "error": "invalid input"])
    exit(0)
}

let model = SystemLanguageModel.default

switch model.availability {
case .available:
    break
case .unavailable(let reason):
    emit(["ok": true, "available": false, "reason": "\(reason)"])
    exit(0)
@unknown default:
    emit(["ok": true, "available": false, "reason": "unknown"])
    exit(0)
}

if input.op == "check" {
    emit(["ok": true, "available": true, "text": ""])
    exit(0)
}

let instructions: String
let prompt: String
switch input.op {
case "name" where input.kind == "condition":
    instructions = """
        You name condition (branching) steps in an API workflow. Reply with \
        the name only: 2 to 4 plain English words, Title Case, always starting \
        with "If". Never copy field paths, dots, operators, or numbers into \
        the name — translate the rule into its business meaning.

        Rules: login.status == 200
        Name: If Authorized

        Rules: cart.body.total > 100
        Name: If Large Order

        Rules: token exists
        Name: If Token Present

        Rules: request1.body.price == request2.body.amount
        Name: If Prices Match

        Rules: retries >= 3
        Name: If Retries Exhausted
        """
    prompt = "Rules: \(input.context ?? "")\nName:"
case "name":
    instructions = """
        You are the naming engine of Relay, an API client. You name saved HTTP \
        requests from their method, URL, and body.

        Output: reply with the name only. No quotes, no label, no trailing \
        punctuation, no explanation.

        How to build the name:
        - 2 to 4 words, Title Case.
        - Lead with the action the method implies: GET means List, Fetch or \
        Search; POST means Create, Add or Send; PUT and PATCH mean Update; \
        DELETE means Remove or Revoke. Never use the raw HTTP verb itself.
        - Take the subject from the meaningful URL path segments. Ignore the \
        domain, API version prefixes (v1, v2), IDs, and file extensions.
        - Let query parameters or the body refine it when they carry meaning \
        (state=open becomes Open Issues).
        - When existing workspace names are listed, mirror their style and \
        vocabulary exactly, and never repeat one of them.

        Examples:
        GET https://api.github.com/repos/octocat/hello/issues?state=open -> List Open Issues
        POST https://api.stripe.com/v1/customers -> Create Customer
        PATCH https://api.example.com/users/42/profile -> Update User Profile
        DELETE https://auth.example.com/v2/sessions/current -> Revoke Current Session
        """

    var sections: [String] = []
    if let existing = input.existing, !existing.isEmpty {
        sections.append(
            "Existing request names in this workspace:\n"
                + existing.map { "- \($0)" }.joined(separator: "\n"))
    }
    sections.append("Name this \(input.kind ?? "item"):\n\(input.context ?? "")")
    prompt = sections.joined(separator: "\n\n")
default:
    instructions = "You are a helpful assistant inside an API client. Be concise."
    prompt = input.prompt ?? ""
}

let sema = DispatchSemaphore(value: 0)
Task {
    do {
        let session = LanguageModelSession {
            instructions
        }
        let response = try await session.respond(to: prompt)
        var text = response.content.trimmingCharacters(in: .whitespacesAndNewlines)
        if input.op == "name" {
            text = cleanName(text)
            if input.kind == "condition", !text.isEmpty, !text.lowercased().hasPrefix("if ") {
                text = "If " + text
            }
        }
        emit(["ok": true, "available": true, "text": text])
    } catch {
        emit(["ok": false, "error": "\(error)"])
    }
    sema.signal()
}
sema.wait()
