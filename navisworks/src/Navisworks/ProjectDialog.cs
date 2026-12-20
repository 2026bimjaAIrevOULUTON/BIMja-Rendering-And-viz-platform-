// The Project button's window: open a saved BIMja project (.BIMjaApp), save the current setup as one, or open the studio
// for the model that is open. A plain Windows Forms dialog that scales with the display. MIT licence, see LICENSE.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using BIMja.NavisworksBridge.Core;
using NwApp = Autodesk.Navisworks.Api.Application;

namespace BIMja.NavisworksBridge.Navisworks
{
    sealed class ProjectDialog : Form
    {
        readonly ListBox _recent = new ListBox { Dock = DockStyle.Fill, IntegralHeight = false, AccessibleName = "Recent projects" };
        readonly Label _now = new Label { Dock = DockStyle.Fill, AutoSize = true, Padding = new Padding(0, 0, 0, 8), AccessibleName = "Current model and export" };
        List<string> _files = new List<string>();

        static string ProjectsFolder => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "BIMja", "projects");
        const string Filter = "BIMja project (*" + AppProject.Extension + ")|*" + AppProject.Extension;

        internal ProjectDialog()
        {
            Text = "BIMja Project"; StartPosition = FormStartPosition.CenterScreen; AutoScaleMode = AutoScaleMode.Dpi; Font = SystemFonts.MessageBoxFont;
            MinimumSize = new Size(520, 400); Size = new Size(640, 460); ShowIcon = false; ShowInTaskbar = false; MinimizeBox = false; MaximizeBox = false; KeyPreview = true;
            KeyDown += (s, e) => { if (e.KeyCode == Keys.Escape) Close(); };

            var grid = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 3, Padding = new Padding(12) };
            grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100)); grid.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            grid.RowStyles.Add(new RowStyle(SizeType.AutoSize)); grid.RowStyles.Add(new RowStyle(SizeType.AutoSize)); grid.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            grid.Controls.Add(_now, 0, 0); grid.SetColumnSpan(_now, 2);
            grid.Controls.Add(new Label { Text = "Recent projects (double-click to open)", AutoSize = true, Padding = new Padding(0, 0, 0, 4) }, 0, 1);
            grid.Controls.Add(_recent, 0, 2);

            var buttons = new FlowLayoutPanel { FlowDirection = FlowDirection.TopDown, AutoSize = true, Dock = DockStyle.Fill, WrapContents = false, Padding = new Padding(8, 0, 0, 0) };
            buttons.Controls.Add(Button("&Open project...", "Open a saved BIMja project: its Navisworks model and the studio with its materials, light, views and videos", OpenClicked));
            buttons.Controls.Add(Button("&Save project as...", "Save the model that is open, its .bimja files and the studio's setup as a BIMja project file", SaveClicked));
            buttons.Controls.Add(Button("Open the s&tudio", "Open the rendering studio in the browser with this model's last export", (s, e) => Try(() => Commands.ShowInStudio(null, CurrentExports(), "open"))));
            buttons.Controls.Add(Button("&Link agent folder...", "Advanced: the folder AI agents (MCP) use for this model, and their setup on the clipboard", LinkClicked));
            buttons.Controls.Add(Button("&Close", "Close this window", (s, e) => Close()));
            grid.Controls.Add(buttons, 1, 2);
            Controls.Add(grid);

            _recent.DoubleClick += (s, e) => { if (_recent.SelectedIndex >= 0 && _recent.SelectedIndex < _files.Count) OpenFile(_files[_recent.SelectedIndex]); };
            _recent.KeyDown += (s, e) => { if (e.KeyCode == Keys.Enter && _recent.SelectedIndex >= 0 && _recent.SelectedIndex < _files.Count) { e.Handled = true; OpenFile(_files[_recent.SelectedIndex]); } };
            Refill();
        }

        static Button Button(string text, string help, EventHandler click)
        {
            var b = new Button { Text = text, AutoSize = true, MinimumSize = new Size(170, 0), Margin = new Padding(0, 0, 0, 8), AccessibleDescription = help };
            b.Click += click; return b;
        }

        static List<string> CurrentExports()
        {
            try { return AppState.LastExport(AppState.DefaultPath, Bridge.DocumentKey())?.files ?? new List<string>(); }
            catch (BridgeException) { return new List<string>(); }
        }

        void Refill()
        {
            var doc = NwApp.ActiveDocument; var exports = CurrentExports();
            _now.Text = "Model: " + (doc == null ? "none open" : string.IsNullOrEmpty(doc.FileName) ? doc.Title + " (not saved yet)" : Path.GetFileName(doc.FileName)) + "\n" +
                        "Last export: " + (exports.Count == 0 ? "none yet (press Export BIMja)" : exports.Count + " .bimja file(s) in " + Path.GetDirectoryName(exports[0])) + "\n" +
                        "Studio: " + (StudioLink.Running() != null ? "running on this PC" : "not running (opening a project starts it)");
            _files = AppState.Recent(AppState.DefaultPath);
            _recent.Items.Clear(); foreach (var f in _files) _recent.Items.Add(Path.GetFileNameWithoutExtension(f) + "   (" + Path.GetDirectoryName(f) + ")");
        }

        void Try(Func<string> work)
        {
            try { var msg = work(); if (!string.IsNullOrEmpty(msg)) MessageBox.Show(this, msg, Commands.Title, MessageBoxButtons.OK, MessageBoxIcon.Information); }
            catch (Exception e) { MessageBox.Show(this, e.Message, Commands.Title, MessageBoxButtons.OK, MessageBoxIcon.Warning); }
            Refill();
        }

        void OpenFile(string file) => Try(() => Commands.OpenProject(file));

        void OpenClicked(object sender, EventArgs e)
        {
            Directory.CreateDirectory(ProjectsFolder);
            using (var pick = new OpenFileDialog { Title = "Open a BIMja project", Filter = Filter, InitialDirectory = ProjectsFolder, CheckFileExists = true })
                if (pick.ShowDialog(this) == DialogResult.OK) OpenFile(pick.FileName);
        }

        void SaveClicked(object sender, EventArgs e)
        {
            var doc = NwApp.ActiveDocument; if (doc == null) { MessageBox.Show(this, "Open a model in Navisworks first.", Commands.Title); return; }
            Directory.CreateDirectory(ProjectsFolder);
            var name = AppProject.SafeName(string.IsNullOrEmpty(doc.FileName) ? doc.Title : Path.GetFileNameWithoutExtension(doc.FileName));
            using (var pick = new SaveFileDialog { Title = "Save as a BIMja project", Filter = Filter, InitialDirectory = ProjectsFolder, FileName = name + AppProject.Extension, AddExtension = true, DefaultExt = AppProject.Extension.TrimStart('.'), OverwritePrompt = true })
                if (pick.ShowDialog(this) == DialogResult.OK) Try(() => Commands.SaveProject(pick.FileName));
        }

        /// <summary>Advanced (what the Connect button did before version 0.3): the viz project folder for AI agents, and their MCP setup.</summary>
        void LinkClicked(object sender, EventArgs e) => Try(() =>
        {
            var (folder, _) = Bridge.Project();
            using (var pick = new FolderBrowserDialog { Description = "Folder for AI agents working on this model (scene, viz edits and renders go here)", SelectedPath = folder, ShowNewFolderButton = true })
            {
                Directory.CreateDirectory(folder);
                if (pick.ShowDialog(this) != DialogResult.OK) return null;
                folder = pick.SelectedPath;
            }
            ProjectLinks.Set(ProjectLinks.DefaultPath, Bridge.DocumentKey(), folder);
            var (file, prefix) = Converter.Find();
            var mcp = file == null ? "(BIMja Render's command line was not found: set BIMJA_RENDER_CLI to bin\\bimja-render.mjs)" : Json.Write(new Dictionary<string, object>
            {
                ["mcpServers"] = new Dictionary<string, object> { ["bimja-render"] = new Dictionary<string, object> { ["command"] = file, ["args"] = file == "node" ? new object[] { prefix.Trim().Trim('"'), "mcp" } : new object[] { "mcp" } } }
            }, true);
            Clipboard.SetText("BIMja project: " + folder + Environment.NewLine + "MCP server for your agent:" + Environment.NewLine + mcp);
            return "Linked " + folder + "\nThe folder and the agent's MCP setup are on the clipboard.";
        });
    }
}
