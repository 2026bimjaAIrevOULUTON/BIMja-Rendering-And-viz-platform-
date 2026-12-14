// The connector status window's "Copy diagnostics" text, safe to paste into a GitHub issue: tokens are never included,
// the Windows user folder becomes %USERPROFILE%, and model and project names become <model> and <project> (issue #11
// and #12: "do not post project files, paths, screenshots, credentials, model names or geometry"). MIT licence.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;

namespace BIMja.NavisworksBridge.Core
{
    public static class Diagnostics
    {
        /// <summary>Lines of "label: value", with secrets removed and private names replaced.</summary>
        public static string Report(IEnumerable<KeyValuePair<string, string>> facts, string userProfile, IEnumerable<string> secrets, IDictionary<string, string> names)
        {
            var sb = new StringBuilder("BIMja Navisworks connector diagnostics (tokens, model and project names removed)" + Environment.NewLine);
            foreach (var kv in facts) sb.Append(kv.Key).Append(": ").Append(Redact(kv.Value ?? "", userProfile, secrets, names)).Append(Environment.NewLine);
            return sb.ToString();
        }

        public static string Redact(string text, string userProfile, IEnumerable<string> secrets, IDictionary<string, string> names)
        {
            foreach (var s in (secrets ?? Enumerable.Empty<string>()).Where(s => !string.IsNullOrEmpty(s) && s.Length >= 6)) text = Replace(text, s, "<token>");
            // longest names first, so "Tower A east" is replaced before "Tower A"
            foreach (var kv in (names ?? new Dictionary<string, string>()).Where(kv => !string.IsNullOrEmpty(kv.Key) && kv.Key.Length >= 2).OrderByDescending(kv => kv.Key.Length)) text = Replace(text, kv.Key, kv.Value);
            if (!string.IsNullOrEmpty(userProfile)) text = Replace(text, userProfile.TrimEnd('\\', '/'), "%USERPROFILE%");
            return text;
        }

        static string Replace(string text, string find, string with)
        {
            var sb = new StringBuilder(); int i = 0, j;
            while ((j = text.IndexOf(find, i, StringComparison.OrdinalIgnoreCase)) >= 0) { sb.Append(text, i, j - i).Append(with); i = j + find.Length; }
            return sb.Append(text, i, text.Length - i).ToString();
        }
    }
}
