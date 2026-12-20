// The BIMja tab on the Navisworks ribbon: four buttons with icons (Connect, Export BIMja, Send / Update, Project).
// MIT licence, see LICENSE.
//
// Navisworks builds the tab from Ribbon\BIMjaRibbon.xaml (installed next to the DLL and in its en-US folder) and from the
// attributes below; the icons are the .ico files installed next to the DLL and in its Images folder.
//
// This file is compiled when BIMJA_RIBBON is defined (the installers define it and fall back to a build without it if a
// Navisworks release does not have these API types). The same four commands are also registered as plain add-in buttons
// (Plugins.cs): they show on the "Tool add-ins" tab only when the BIMja tab is not on the ribbon, so the buttons are never
// lost and never doubled.
using System;
using System.Collections;
using System.Linq;
using System.Reflection;
#if BIMJA_RIBBON || BIMJA_HIDE
using Autodesk.Navisworks.Api.Plugins;
#endif

namespace BIMja.NavisworksBridge.Navisworks
{
    static class RibbonState
    {
        internal const string TabId = "ID_BIMja_Tab";
        /// <summary>Navisworks asked the BIMja tab's plug-in about one of its commands: the tab is live.</summary>
        internal static bool Asked { get; set; }

        /// <summary>Is the BIMja tab on the ribbon? Looked up in Autodesk's ribbon (AdWindows) by name, so nothing here depends on that DLL at compile time.</summary>
        internal static bool TabShown()
        {
            try
            {
                var asm = AppDomain.CurrentDomain.GetAssemblies().FirstOrDefault(a => a.GetName().Name == "AdWindows"); if (asm == null) return Asked;
                var ribbon = asm.GetType("Autodesk.Windows.ComponentManager")?.GetProperty("Ribbon", BindingFlags.Public | BindingFlags.Static)?.GetValue(null, null); if (ribbon == null) return Asked;
                if (!(ribbon.GetType().GetProperty("Tabs")?.GetValue(ribbon, null) is IEnumerable tabs)) return Asked;
                foreach (var tab in tabs)
                {
                    if (tab == null) continue;
                    var id = tab.GetType().GetProperty("Id")?.GetValue(tab, null) as string;
                    if (id != null && id.IndexOf(TabId, StringComparison.OrdinalIgnoreCase) >= 0) return true;
                }
                return false;
            }
            catch (Exception) { return Asked; }
        }

#if BIMJA_HIDE
        /// <summary>For the plain add-in buttons: hidden while the BIMja tab is on the ribbon.</summary>
        internal static CommandState FallbackState()
        {
            var shown = TabShown();
            var state = new CommandState();
            state.IsVisible = !shown; state.IsEnabled = !shown; state.IsChecked = false;
            return state;
        }
#endif
    }

#if BIMJA_RIBBON
    [Plugin("BIMjaRibbon", "BMJR", DisplayName = "BIMja")]
    [RibbonLayout("BIMjaRibbon.xaml")]
    [RibbonTab(RibbonState.TabId, DisplayName = "BIMja")]
    [Command(BIMjaRibbon.Connect, DisplayName = "Connect", Icon = "BIMjaConnect_16.ico", LargeIcon = "BIMjaConnect_32.ico",
        ToolTip = "Connect Navisworks to the BIMja rendering studio on this PC and open it")]
    [Command(BIMjaRibbon.Export, DisplayName = "Export BIMja", Icon = "BIMjaExport_16.ico", LargeIcon = "BIMjaExport_32.ico",
        ToolTip = "Export the selection (or the whole model) as .bimja files for the rendering studio")]
    [Command(BIMjaRibbon.Send, DisplayName = "Send / Update", Icon = "BIMjaSend_16.ico", LargeIcon = "BIMjaSend_32.ico",
        ToolTip = "Export again and update the open studio page: geometry and properties are replaced, materials and views are kept")]
    [Command(BIMjaRibbon.Project, DisplayName = "Project", Icon = "BIMjaProject_16.ico", LargeIcon = "BIMjaProject_32.ico",
        ToolTip = "Open a saved BIMja project (.BIMjaApp) or save this model, its exports and the studio setup as one")]
    public sealed class BIMjaRibbon : CommandHandlerPlugin
    {
        internal const string Connect = "ID_BIMja_Connect", Export = "ID_BIMja_Export", Send = "ID_BIMja_Send", Project = "ID_BIMja_Project";

        public override int ExecuteCommand(string commandId, params string[] parameters)
        {
            switch (commandId)
            {
                case Connect: return Commands.Run(Commands.Connect);
                case Export: return Commands.Run(Commands.ExportBimja);
                case Send: return Commands.Run(Commands.Send);
                case Project: return Commands.Run(Commands.Project);
                default: return 0;
            }
        }

        public override CommandState CanExecuteCommand(string commandId)
        {
            RibbonState.Asked = true;
            var state = new CommandState();
            state.IsVisible = true; state.IsEnabled = true; state.IsChecked = false;
            return state;
        }
    }
#endif
}
