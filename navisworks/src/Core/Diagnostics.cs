// The connection window's "Copy diagnostics" (issue #11): what the person can paste into an issue or a chat to say what
// is wrong, with nothing private in it. Tokens are removed, the model and project names become <model> and <project>,
// and the user's own folder becomes %USERPROFILE%. Pure C#: tested by navisworks/tests. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

namespace BIMja.NavisworksBridge.Core
{
    public static class Diagnostics
    {
        /// <summary>
        /// text with every secret replaced by &lt;token&gt;, each private name (value) by its placeholder (key, for example
        /// "&lt;model&gt;"), the user folder by %USERPROFILE%, and anything that looks like a bearer token or a #token= link cut.
        /// </summary>
        public static string Redact(string text, IEnumerable<string> secrets = null, IDictionary<string, string> names = null, string userFolder = null)
        {
            if (string.IsNullOrEmpty(text)) return text ?? "";
            foreach (var s in (secrets ?? Enumerable.Empty<string>()).Where(s => !string.IsNullOrEmpty(s) && s.Length >= 8)) text = text.Replace(s, "<token>");
            if (names != null)
                foreach (var kv in names.Where(kv => !string.IsNullOrWhiteSpace(kv.Value) && kv.Value.Length >= 3).OrderByDescending(kv => kv.Value.Length))
                    text = Regex.Replace(text, Regex.Escape(kv.Value), kv.Key, RegexOptions.IgnoreCase);
            if (!string.IsNullOrEmpty(userFolder) && userFolder.Length >= 4) text = Regex.Replace(text, Regex.Escape(userFolder.TrimEnd('\\', '/')), "%USERPROFILE%", RegexOptions.IgnoreCase);
            text = Regex.Replace(text, @"(?i)(bearer\s+|#token=|[?&]token=)[A-Za-z0-9._~\-]{8,}", "$1<token>");
            return text;
        }

        /// <summary>Lines "key: value" in order, redacted as above, with a header saying what it is.</summary>
        public static string Report(IEnumerable<KeyValuePair<string, string>> facts, IEnumerable<string> secrets = null, IDictionary<string, string> names = null, string userFolder = null)
        {
            var sb = new StringBuilder("BIMja Navisworks connection, diagnostics (tokens, model and project names removed)").AppendLine();
            foreach (var kv in facts) sb.Append(kv.Key).Append(": ").AppendLine(kv.Value ?? "");
            return Redact(sb.ToString(), secrets, names, userFolder);
        }
    }
}
