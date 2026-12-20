// COMPILE CHECK ONLY. Hand-written stand-ins for the few Autodesk Navisworks API members the add-in uses, so CI (and
// anyone without Navisworks) can check that navisworks/src compiles. They are never shipped or loaded by Navisworks:
// the real add-in is built against your installed Navisworks DLLs. Member names follow Autodesk's API documentation;
// if a real build fails where this one passes, the stub is wrong, not Navisworks. MIT licence.
//
// Most of them do nothing. The selection tree (ModelItem, its properties and box) and the geometry path (ComApiBridge)
// hold what a test puts in them, and count the calls made (StubCalls), so navisworks/tests can run the add-in's tree
// walk and geometry read on an invented model and compare them with the way they worked before.
using System;
using System.Collections;
using System.Collections.Generic;

namespace Autodesk.Navisworks.Api
{
    public enum Units { Meters, Centimeters, Millimeters, Feet, Inches }
    public static class UnitConversion { public static double ScaleFactor(Units from, Units to) => 1; }
    public sealed class Progress { public bool Update(double fraction) => true; }
    public static class Application
    {
        public static Document ActiveDocument => null;
        public static Progress BeginProgress(string title) => new Progress();
        public static void EndProgress() { }
    }
    public sealed class Point3D { public double X, Y, Z; public Point3D() { } public Point3D(double x, double y, double z) { X = x; Y = y; Z = z; } }
    public sealed class Rotation3D { public double A, B, C, D; public Rotation3D() { } public Rotation3D(double a, double b, double c, double d) { A = a; B = b; C = c; D = d; } }
    /// <summary>Calls into the stand-in model, counted for the tests.</summary>
    public static class StubCalls { public static long Count; }
    public sealed class BoundingBox3D { public bool IsEmpty { get; set; } = true; public Point3D Min = new Point3D(), Max = new Point3D(); }
    public sealed class Color { public double R, G, B; public Color() { } public Color(double r, double g, double b) { R = r; G = g; B = b; } }
    public sealed class ModelGeometry { public Color ActiveColor = new Color(); public double ActiveTransparency; }
    public sealed class VariantData { public string Text = ""; public string ToDisplayString() => Text; public static VariantData FromDisplayString(string s) => new VariantData { Text = s }; }
    public sealed class DataProperty { public string DisplayName = ""; public VariantData Value; }
    public sealed class PropertyCategory { public string DisplayName = ""; public IEnumerable<DataProperty> Properties = new DataProperty[0]; }
    public sealed class PropertyCategoryCollection : IEnumerable<PropertyCategory>
    {
        public List<PropertyCategory> List = new List<PropertyCategory>();
        public DataProperty FindPropertyByDisplayName(string category, string property)
        {
            StubCalls.Count++;
            foreach (var c in List) if (c.DisplayName == category) foreach (var p in c.Properties) if (p.DisplayName == property) return p;
            return null;
        }
        public IEnumerator<PropertyCategory> GetEnumerator() => List.GetEnumerator();
        IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
    }
    public sealed class ModelItem
    {
        // what a test fills in (the add-in only reads the members below)
        public string StubName = "", StubClass = ""; public Guid StubGuid; public bool StubGeometry, StubHidden;
        public ModelItem StubParent; public List<ModelItem> StubChildren = new List<ModelItem>();
        public ModelGeometry StubModelGeometry = new ModelGeometry(); public PropertyCategoryCollection StubProperties = new PropertyCategoryCollection(); public BoundingBox3D StubBox = new BoundingBox3D();

        public string DisplayName { get { StubCalls.Count++; return StubName; } }
        public string ClassDisplayName { get { StubCalls.Count++; return StubClass; } }
        public Guid InstanceGuid { get { StubCalls.Count++; return StubGuid; } }
        public bool HasGeometry { get { StubCalls.Count++; return StubGeometry; } }
        public bool IsHidden { get { StubCalls.Count++; return StubHidden; } }
        public IEnumerable<ModelItem> DescendantsAndSelf { get { StubCalls.Count++; yield return this; foreach (var c in StubChildren) foreach (var d in c.DescendantsAndSelf) yield return d; } }
        public IEnumerable<ModelItem> AncestorsAndSelf { get { for (var a = this; a != null; a = a.StubParent) { StubCalls.Count++; yield return a; } } }
        public IEnumerable<ModelItem> Ancestors { get { for (var a = StubParent; a != null; a = a.StubParent) { StubCalls.Count++; yield return a; } } }
        public IEnumerable<ModelItem> Children { get { StubCalls.Count++; return StubChildren; } }
        public ModelGeometry Geometry { get { StubCalls.Count++; return StubModelGeometry; } }
        public PropertyCategoryCollection PropertyCategories { get { StubCalls.Count++; return StubProperties; } }
        public BoundingBox3D BoundingBox() { StubCalls.Count++; return StubBox; }
    }
    public sealed class ModelItemCollection : IEnumerable<ModelItem>
    {
        readonly List<ModelItem> _items = new List<ModelItem>();
        public int Count => _items.Count;
        public void Add(ModelItem item) { _items.Add(item); } public void AddRange(IEnumerable<ModelItem> items) { _items.AddRange(items); }
        public BoundingBox3D BoundingBox() => new BoundingBox3D();
        public IEnumerator<ModelItem> GetEnumerator() => _items.GetEnumerator();
        IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
    }
    public sealed class Selection { public ModelItemCollection SelectedItems = new ModelItemCollection(); public void SelectAll() { } public void Clear() { } public void CopyFrom(IEnumerable<ModelItem> items) { } }
    public sealed class SearchCondition
    {
        public static SearchCondition HasPropertyByDisplayName(string category, string property) => new SearchCondition();
        public SearchCondition EqualValue(VariantData v) => this; public SearchCondition DisplayStringContains(string s) => this;
    }
    public enum SearchLocations { Self, Descendants, DescendantsAndSelf }
    public sealed class SearchConditionCollection { public void Add(SearchCondition c) { } }
    public sealed class Search
    {
        public Selection Selection = new Selection(); public SearchLocations Locations; public SearchConditionCollection SearchConditions = new SearchConditionCollection();
        public bool PruneBelowMatch { get; set; }
        /// <summary>What a test wants every search to find (null: nothing).</summary>
        public static Func<IEnumerable<ModelItem>> StubFind;
        public ModelItemCollection FindAll(Document doc, bool quick) { var c = new ModelItemCollection(); if (StubFind != null) c.AddRange(StubFind()); return c; }
    }
    public enum ViewpointProjection { Perspective, Orthographic }
    public sealed class Viewpoint
    {
        public ViewpointProjection Projection; public Point3D Position = new Point3D(); public Rotation3D Rotation = new Rotation3D();
        public double HeightField, FocalDistance; public bool HasFocalDistance;
        public Viewpoint CreateCopy() => new Viewpoint();
    }
    public sealed class ViewpointHolder { public Viewpoint Value = new Viewpoint(); public Viewpoint CreateCopy() => new Viewpoint(); public void CopyFrom(Viewpoint v) { } }
    public class SavedItem { public string DisplayName { get; set; } = ""; }
    public sealed class SavedViewpoint : SavedItem { public SavedViewpoint() { } public SavedViewpoint(Viewpoint v) { Viewpoint = v; } public Viewpoint Viewpoint = new Viewpoint(); }
    public class GroupItem : SavedItem { public IEnumerable<SavedItem> Children = new SavedItem[0]; }
    public sealed class FolderItem : GroupItem { }
    public sealed class SavedViewpointAnimation : GroupItem { }
    public sealed class SavedViewpoints
    {
        public GroupItem RootItem = new GroupItem(); public SavedItem CurrentSavedViewpoint { get; set; }
        public void AddCopy(GroupItem parent, SavedItem item) { } public void Remove(GroupItem parent, SavedItem item) { } public void ReplaceWithCopy(GroupItem parent, int index, SavedItem item) { }
    }
    public sealed class DocumentModels
    {
        public IEnumerable<ModelItem> RootItems = new ModelItem[0];
        public void OverridePermanentColor(IEnumerable<ModelItem> items, Color color) { }
        public void OverridePermanentTransparency(IEnumerable<ModelItem> items, double transparency) { }
        public void ResetPermanentMaterials(IEnumerable<ModelItem> items) { }
        public void ResetAllPermanentMaterials() { }
    }
    public sealed class SelectionSet : GroupItem
    {
        public SelectionSet() { } public SelectionSet(Search search) { } public SelectionSet(ModelItemCollection items) { }
        public bool HasSearch => false;
        public ModelItemCollection GetSelectedItems(Document doc) => new ModelItemCollection();
    }
    public sealed class DocumentSelectionSets
    {
        public GroupItem RootItem = new GroupItem();
        public void AddCopy(GroupItem parent, SavedItem item) { } public void Remove(GroupItem parent, SavedItem item) { } public void ReplaceWithCopy(GroupItem parent, int index, SavedItem item) { }
    }
    public sealed class Document
    {
        public string FileName = "", Title = "";
        public void OpenFile(string fileName) { }
        public Units Units;
        public Selection CurrentSelection = new Selection();
        public SavedViewpoints SavedViewpoints = new SavedViewpoints();
        public DocumentSelectionSets SelectionSets = new DocumentSelectionSets();
        public ViewpointHolder CurrentViewpoint = new ViewpointHolder();
        public DocumentModels Models = new DocumentModels();
    }
}

namespace Autodesk.Navisworks.Api.Plugins
{
    [AttributeUsage(AttributeTargets.Class)]
    public sealed class PluginAttribute : Attribute { public PluginAttribute(string name, string developerId) { } public string DisplayName { get; set; } public string ToolTip { get; set; } }
    public enum AddInLocation { None, AddIn, Help, Export, Import }
    [AttributeUsage(AttributeTargets.Class)]
    public sealed class AddInPluginAttribute : Attribute { public AddInPluginAttribute(AddInLocation location) { } public bool LoadForCanExecute { get; set; } public CallCanExecute CallCanExecute { get; set; } public string Icon { get; set; } public string LargeIcon { get; set; } }
    public enum CallCanExecute { Always, DocumentNotClear, DocumentNotClearAndNotBusy }
    public sealed class CommandState { public bool IsVisible { get; set; } public bool IsEnabled { get; set; } public bool IsChecked { get; set; } }
    public abstract class Plugin { }
    public abstract class EventWatcherPlugin : Plugin { public abstract void OnLoaded(); public abstract void OnUnloading(); }
    public abstract class AddInPlugin : Plugin { public abstract int Execute(params string[] parameters); public virtual CommandState CanExecute() => new CommandState(); }
    // The custom ribbon tab (Navisworks/Ribbon.cs): a command handler with a XAML layout, a tab and its commands.
    [AttributeUsage(AttributeTargets.Class)]
    public sealed class RibbonLayoutAttribute : Attribute { public RibbonLayoutAttribute(string layoutFile) { } }
    [AttributeUsage(AttributeTargets.Class, AllowMultiple = true)]
    public sealed class RibbonTabAttribute : Attribute { public RibbonTabAttribute(string id) { } public string DisplayName { get; set; } public bool LoadForCanExecute { get; set; } }
    [AttributeUsage(AttributeTargets.Class, AllowMultiple = true)]
    public sealed class CommandAttribute : Attribute { public CommandAttribute(string id) { } public string DisplayName { get; set; } public string Icon { get; set; } public string LargeIcon { get; set; } public string ToolTip { get; set; } public string ExtendedToolTip { get; set; } public bool LoadForCanExecute { get; set; } public CallCanExecute CallCanExecute { get; set; } }
    public abstract class CommandHandlerPlugin : Plugin
    {
        public abstract int ExecuteCommand(string commandId, params string[] parameters);
        public virtual CommandState CanExecuteCommand(string commandId) => new CommandState();
    }
}

namespace Autodesk.Navisworks.Api.Interop.ComApi
{
    public enum nwEVertexProperty { eNORMAL = 1, eCOLOR = 2, eTEX_COORD = 4 }
    public interface InwSimpleVertex { object coord { get; } }
    public interface InwSimplePrimitivesCB
    {
        void Triangle(InwSimpleVertex v1, InwSimpleVertex v2, InwSimpleVertex v3);
        void Line(InwSimpleVertex v1, InwSimpleVertex v2);
        void Point(InwSimpleVertex v1);
        void SnapPoint(InwSimpleVertex v1);
    }
    public interface InwLTransform3f3 { object Matrix { get; } }
    public interface InwOaPath { object ArrayData { get; } }
    public interface InwOaFragment3
    {
        InwOaPath path { get; }
        object GetLocalToWorldMatrix();
        void GenerateSimplePrimitives(nwEVertexProperty vertexProperties, InwSimplePrimitivesCB callback);
    }
    public interface InwOaPath3 : InwOaPath { IEnumerable Fragments(); }
}

namespace Autodesk.Navisworks.Api.Interop.ComApi
{
    // Exporter options, saved views and the state object (Navisworks' COM API, used by Renderer.cs).
    public enum nwEObjectType { eObjectType_nwOaProperty }
    public enum nwEExportStatus { eExport_OK, eExport_CANCELLED, eExport_FAILED, eExport_UNIMPLEMENTED }
    public enum nwESavedViewType { eSavedViewType_View, eSavedViewType_Anim, eSavedViewType_Folder, eSavedViewType_Cut }
    public interface InwOaProperty { string name { get; set; } string UserName { get; } object value { get; set; } }
    public interface InwOaPropertyColl : IEnumerable { void Add(object item); }
    public interface InwOaPropertyVec { InwOaPropertyColl Properties(); }
    public interface InwOpSavedView { string name { get; } nwESavedViewType Type { get; } }
    public interface InwOpAnimView : InwOpSavedView { }
    public interface InwOpFolderView : InwOpSavedView { object SavedViews(); }
    public interface InwOpState10
    {
        InwOaPropertyVec GetIOPluginOptions(string name);
        nwEExportStatus DriveIOPlugin(string name, string filename, InwOaPropertyVec options);
        InwOaPropertyVec get_PluginOptions(string name);
        void set_PluginOptions(string name, InwOaPropertyVec options);
        object ObjectFactory(nwEObjectType type, object a, object b);
        InwOpAnimView CurrentAnimation { get; set; }
        object SavedViews();
    }
}

namespace Autodesk.Navisworks.Api.ComApi
{
    public static class ComApiBridge
    {
        /// <summary>The geometry path a test gives an item (null: none).</summary>
        public static Func<Autodesk.Navisworks.Api.ModelItem, Autodesk.Navisworks.Api.Interop.ComApi.InwOaPath> StubPath;
        public static Autodesk.Navisworks.Api.Interop.ComApi.InwOaPath ToInwOaPath(Autodesk.Navisworks.Api.ModelItem item) => StubPath?.Invoke(item);
        public static Autodesk.Navisworks.Api.Interop.ComApi.InwOpState10 State => null;
    }
}
