// Small JSON writer and reader, so the add-in needs no NuGet packages inside Navisworks.
// Objects are Dictionary<string, object>, arrays are List<object> (or any IEnumerable when writing), numbers are double.
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace BIMja.NavisworksBridge.Core
{
    public static class Json
    {
        public static string Write(object value, bool indent = false)
        {
            var sb = new StringBuilder();
            WriteValue(sb, value, indent, 0);
            return sb.ToString();
        }

        static void WriteValue(StringBuilder sb, object v, bool indent, int depth)
        {
            if (depth > 64) throw new InvalidOperationException("JSON nesting too deep");
            switch (v)
            {
                case null: sb.Append("null"); return;
                case string s: WriteString(sb, s); return;
                case bool b: sb.Append(b ? "true" : "false"); return;
                case double d: WriteNumber(sb, d); return;
                case float f: WriteNumber(sb, f); return;
                case int i: sb.Append(i.ToString(CultureInfo.InvariantCulture)); return;
                case long l: sb.Append(l.ToString(CultureInfo.InvariantCulture)); return;
                case IDictionary<string, object> o:
                    {
                        sb.Append('{'); var first = true;
                        foreach (var kv in o)
                        {
                            if (!first) sb.Append(','); first = false;
                            Newline(sb, indent, depth + 1); WriteString(sb, kv.Key); sb.Append(indent ? ": " : ":"); WriteValue(sb, kv.Value, indent, depth + 1);
                        }
                        if (!first) Newline(sb, indent, depth);
                        sb.Append('}'); return;
                    }
                case IEnumerable e:
                    {
                        sb.Append('['); var first = true;
                        foreach (var x in e) { if (!first) sb.Append(','); first = false; WriteValue(sb, x, false, depth + 1); }
                        sb.Append(']'); return;
                    }
                default: WriteString(sb, Convert.ToString(v, CultureInfo.InvariantCulture)); return;
            }
        }

        static void Newline(StringBuilder sb, bool indent, int depth) { if (indent) { sb.Append('\n'); sb.Append(' ', depth); } }

        static void WriteNumber(StringBuilder sb, double d)
        {
            if (double.IsNaN(d) || double.IsInfinity(d)) { sb.Append("null"); return; }
            sb.Append(d.ToString("R", CultureInfo.InvariantCulture));
        }

        public static void WriteString(StringBuilder sb, string s)
        {
            sb.Append('"');
            foreach (var c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4")); else sb.Append(c);
                        break;
                }
            }
            sb.Append('"');
        }

        /// <summary>Parse JSON text. Throws FormatException with the position on bad input.</summary>
        public static object Parse(string text)
        {
            var p = new Parser(text ?? "");
            var v = p.Value(0);
            p.Space();
            if (!p.End) throw p.Error("unexpected text after the value");
            return v;
        }

        sealed class Parser
        {
            readonly string s; int i;
            public Parser(string text) { s = text; }
            public bool End => i >= s.Length;
            public FormatException Error(string m) => new FormatException($"JSON: {m} at {i}");
            public void Space() { while (i < s.Length && char.IsWhiteSpace(s[i])) i++; }
            char Next() { if (i >= s.Length) throw Error("unexpected end"); return s[i++]; }

            public object Value(int depth)
            {
                if (depth > 64) throw Error("nesting too deep");
                Space();
                if (End) throw Error("unexpected end");
                var c = s[i];
                if (c == '{')
                {
                    i++; var o = new Dictionary<string, object>(); Space();
                    if (i < s.Length && s[i] == '}') { i++; return o; }
                    while (true)
                    {
                        Space(); if (Next() != '"') throw Error("expected a key");
                        var k = Str(); Space(); if (Next() != ':') throw Error("expected ':'");
                        o[k] = Value(depth + 1); Space();
                        var n = Next(); if (n == '}') return o; if (n != ',') throw Error("expected ',' or '}'");
                    }
                }
                if (c == '[')
                {
                    i++; var a = new List<object>(); Space();
                    if (i < s.Length && s[i] == ']') { i++; return a; }
                    while (true)
                    {
                        a.Add(Value(depth + 1)); Space();
                        var n = Next(); if (n == ']') return a; if (n != ',') throw Error("expected ',' or ']'");
                    }
                }
                if (c == '"') { i++; return Str(); }
                if (Word("true")) return true;
                if (Word("false")) return false;
                if (Word("null")) return null;
                var start = i;
                while (i < s.Length && "+-0123456789.eE".IndexOf(s[i]) >= 0) i++;
                if (start == i) throw Error("unexpected character");
                if (!double.TryParse(s.Substring(start, i - start), NumberStyles.Float, CultureInfo.InvariantCulture, out var d)) throw Error("bad number");
                return d;
            }

            bool Word(string w) { if (string.CompareOrdinal(s, i, w, 0, w.Length) == 0) { i += w.Length; return true; } return false; }

            string Str()
            {
                var sb = new StringBuilder();
                while (true)
                {
                    var c = Next();
                    if (c == '"') return sb.ToString();
                    if (c != '\\') { sb.Append(c); continue; }
                    var e = Next();
                    switch (e)
                    {
                        case 'n': sb.Append('\n'); break;
                        case 'r': sb.Append('\r'); break;
                        case 't': sb.Append('\t'); break;
                        case 'b': sb.Append('\b'); break;
                        case 'f': sb.Append('\f'); break;
                        case 'u':
                            if (i + 4 > s.Length) throw Error("bad \\u escape");
                            sb.Append((char)int.Parse(s.Substring(i, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture)); i += 4; break;
                        default: sb.Append(e); break;
                    }
                }
            }
        }

        // Typed reads from a parsed request body, with defaults.
        public static string GetString(IDictionary<string, object> o, string key, string def = null) =>
            o != null && o.TryGetValue(key, out var v) && v is string s && s.Length > 0 ? s : def;
        public static bool GetBool(IDictionary<string, object> o, string key, bool def = false) =>
            o != null && o.TryGetValue(key, out var v) && v is bool b ? b : def;
        public static double GetNumber(IDictionary<string, object> o, string key, double def) =>
            o != null && o.TryGetValue(key, out var v) && v is double d ? d : def;
    }
}
