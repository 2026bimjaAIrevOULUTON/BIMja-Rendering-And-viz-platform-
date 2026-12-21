// The Connect button's window (issue #11): one resizable window instead of a message box, with a live heartbeat.
// It shows the connection, its address and the bridge file (never the token), a heartbeat every two seconds (the add-in
// asks its own local API off Navisworks' main thread, Core/Heartbeat.cs), the open model, units, selection, the linked
// project folder, the studio, the add-in and Navisworks versions, and the last export with its completeness (#10).
// Buttons: Open studio, Copy diagnostics (redacted, Core/Diagnostics.cs), Restart connection, Close (Esc).
// It is modeless, so Navisworks stays usable while it is open; one window at a time. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;
using BIMja.NavisworksBridge.Core;
using NwApp = Autodesk.Navisworks.Api.Application;

namespace BIMja.NavisworksBridge.Navisworks
{
    sealed class StatusWindow : Form
    {
        static StatusWindow _open;

        /// <summary>Show the window, or bring the open one to the front. studio: what pressing Connect did about the studio.</summary>
        internal static void ShowOrFocus(string studio)
        {
            if (_open != null && !_open.IsDisposed) { _open._studioLine = studio ?? _open._studioLine; _open.RefreshFacts(); _open.Activate(); return; }
            _open = new StatusWindow(studio); _open.Show();
        }

        readonly TableLayoutPanel _table;
        readonly Dictionary<string, TextBox> _values = new Dictionary<string, TextBox>();
        readonly Timer _timer;
        readonly Heartbeat _beat = new Heartbeat(DateTime.UtcNow);
        bool _asking; string _studioLine;

        static readonly string[] Rows =
        {
            "Connection", "Heartbeat", "Address", "Bridge file", "Model", "Units", "Selected items", "Project folder", "Studio", "Last export", "Add-in", "Navisworks",
        };

        StatusWindow(string studio)
        {
            _studioLine = studio;
            Text = "BIMja: connection";
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = SystemFonts.MessageBoxFont;
            StartPosition = FormStartPosition.CenterScreen;
            MinimumSize = new Size(460, 380);
            Size = new Size(620, 460);
            ShowInTaskbar = false;
            KeyPreview = true;
            AccessibleName = "BIMja connection";

            _table = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, Padding = new Padding(10), AutoScroll = true, AccessibleName = "Connection details" };
            _table.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            _table.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            int tab = 0;
            foreach (var row in Rows)
            {
                var label = new Label { Text = row, AutoSize = true, Anchor = AnchorStyles.Left, Margin = new Padding(3, 6, 10, 3) };
                // a read-only text box: it can be selected, copied, reached with Tab and read by a screen reader
                var value = new TextBox { ReadOnly = true, BorderStyle = BorderStyle.None, Dock = DockStyle.Fill, AccessibleName = row, TabIndex = tab++, BackColor = SystemColors.Control, Margin = new Padding(3, 6, 3, 3) };
                _table.RowStyles.Add(new RowStyle(SizeType.AutoSize));
                _table.Controls.Add(label); _table.Controls.Add(value);
                _values[row] = value;
            }

            var buttons = new FlowLayoutPanel { Dock = DockStyle.Bottom, FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Padding = new Padding(8), AccessibleName = "Actions" };
            var close = Button("Close", (s, e) => Close(), tab + 3);
            var restart = Button("Restart connection", (s, e) => Restart(), tab + 2);
            var copy = Button("Copy diagnostics", (s, e) => CopyDiagnostics(), tab + 1);
            var studioButton = Button("Open studio", (s, e) => { _studioLine = Commands.ShowInStudio(null, null, "open"); RefreshFacts(); }, tab);
            buttons.Controls.AddRange(new Control[] { close, restart, copy, studioButton });
            CancelButton = close;

            Controls.Add(_table); Controls.Add(buttons);
            _timer = new Timer { Interval = 2000 };
            _timer.Tick += (s, e) => Tick();
            Shown += (s, e) => { RefreshFacts(); Tick(); _timer.Start(); };
            FormClosed += (s, e) => { _timer.Stop(); _timer.Dispose(); if (ReferenceEquals(_open, this)) _open = null; };
        }

        static Button Button(string text, EventHandler click, int tab)
        {
            var b = new Button { Text = text, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink, Padding = new Padding(8, 2, 8, 2), AccessibleName = text, TabIndex = tab };
            b.Click += click; return b;
        }

        void Set(string row, string value) { if (_values.TryGetValue(row, out var t) && t.Text != (value ?? "")) t.Text = value ?? ""; }

        /// <summary>Ask the local API off the main thread; record the answer back on it.</summary>
        void Tick()
        {
            if (_asking || IsDisposed) return;
            var url = Bridge.Url;
            if (url == null) { _beat.Record(null, DateTime.UtcNow); RefreshFacts(); return; }
            _asking = true;
            Task.Run(() => LocalHttp.Get(url.TrimEnd('/'), "/api/ping", null, 2000)).ContinueWith(t =>
            {
                try
                {
                    if (IsDisposed) return;
                    BeginInvoke(new Action(() => { _asking = false; _beat.Record(t.Status == TaskStatus.RanToCompletion ? t.Result : null, DateTime.UtcNow); RefreshFacts(); }));
                }
                catch (InvalidOperationException) { /* the window closed meanwhile */ }
            });
        }

        /// <summary>Everything the window shows, read now (on Navisworks' main thread). Values that cannot be read say so.</summary>
        List<KeyValuePair<string, string>> Facts()
        {
            string Try(Func<string> f) { try { return f(); } catch (Exception e) { return "unknown (" + e.Message + ")"; } }
            var doc = NwApp.ActiveDocument; var now = DateTime.UtcNow;
            var f = new List<KeyValuePair<string, string>>
            {
                new KeyValuePair<string, string>("Connection", Bridge.Running ? "connected (this PC only)" : Bridge.Status),
                new KeyValuePair<string, string>("Heartbeat", _beat.Text(now)),
                new KeyValuePair<string, string>("Address", Bridge.Url ?? "none"),
                new KeyValuePair<string, string>("Bridge file", BridgeFile.DefaultPath + (File.Exists(BridgeFile.DefaultPath) ? "" : " (missing)")),
                new KeyValuePair<string, string>("Model", doc == null ? "none open" : Try(() => string.IsNullOrEmpty(doc.FileName) ? doc.Title : Path.GetFileName(doc.FileName))),
                new KeyValuePair<string, string>("Units", doc == null ? "" : Try(() => doc.Units.ToString())),
                new KeyValuePair<string, string>("Selected items", doc == null ? "" : Try(() => doc.CurrentSelection.SelectedItems.Count.ToString("N0"))),
                new KeyValuePair<string, string>("Project folder", doc == null ? "" : Try(() => { var (folder, linked) = Bridge.Project(); return folder + (linked ? "" : " (not linked yet: Project links one)"); })),
                new KeyValuePair<string, string>("Studio", Try(() => { var s = StudioLink.Running(); return (s == null ? "not running" : "running at " + s.Base) + (string.IsNullOrEmpty(_studioLine) ? "" : ". " + _studioLine); })),
                new KeyValuePair<string, string>("Last export", LastExport()),
                new KeyValuePair<string, string>("Add-in", typeof(StatusWindow).Assembly.GetName().Version.ToString()),
                new KeyValuePair<string, string>("Navisworks", Exporter.NavisworksVersion),
            };
            return f;
        }

        /// <summary>The last export of this Navisworks session: its state, size and whether it holds everything selected (#10).</summary>
        static string LastExport()
        {
            var job = ExportJobs.Shared.Last; if (job == null) return "none in this session";
            if (job.State == "running") return "running since " + job.Started.ToLocalTime().ToString("HH:mm:ss");
            if (job.State != "done") return job.State + (job.Error == null ? "" : ": " + job.Error);
            if (!(job.Result is IDictionary<string, object> r)) return "done";
            string Num(string k) => r.TryGetValue(k, out var v) && v != null ? Convert.ToInt64(v).ToString("N0") : "?";
            var text = $"done at {job.Finished.ToLocalTime():HH:mm:ss}: {Num("items")} items, {Num("triangles")} triangles";
            if (r.TryGetValue("complete", out var c) && c is bool complete)
                text += complete ? ", complete" : $", not complete: {Num("omitted_count")} items omitted (see manifest.json)";
            return text;
        }

        void RefreshFacts()
        {
            if (IsDisposed) return;
            foreach (var kv in Facts()) Set(kv.Key, kv.Value);
            var alive = _beat.Alive(DateTime.UtcNow);
            if (_values.TryGetValue("Heartbeat", out var hb)) hb.ForeColor = alive ? Color.FromArgb(0, 110, 40) : Color.FromArgb(170, 30, 30);
        }

        void CopyDiagnostics()
        {
            var doc = NwApp.ActiveDocument;
            var names = new Dictionary<string, string>();
            try { if (doc != null) { names["<model>"] = doc.Title; if (!string.IsNullOrEmpty(doc.FileName)) { names["<model file>"] = Path.GetFileName(doc.FileName); names["<model folder>"] = Path.GetDirectoryName(doc.FileName); } } } catch (Exception) { }
            try { if (doc != null) { var (folder, _) = Bridge.Project(); names["<project>"] = folder; } } catch (Exception) { }
            var text = Diagnostics.Report(Facts(), new[] { Bridge.Token, StudioLink.Running()?.Token }, names, Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
            try { Clipboard.SetText(text); MessageBox.Show(this, "Copied. Tokens, the model's name and folder and the project folder were removed.", Commands.Title); }
            catch (Exception e) { MessageBox.Show(this, "Could not copy: " + e.Message, Commands.Title); }
        }

        void Restart()
        {
            if (ExportJobs.Shared.Running != null) { MessageBox.Show(this, "An export is running. Wait for it, or cancel it, before restarting the connection.", Commands.Title); return; }
            Bridge.Stop(); Bridge.Start();
            RefreshFacts(); Tick();
        }
    }
}
