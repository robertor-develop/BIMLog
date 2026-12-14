using System;
using System.Collections.Generic;
using System.Linq;
using Autodesk.Navisworks.Api;
using Autodesk.Navisworks.Api.Clash;

namespace BIMLogLensNext.Native
{
    internal sealed class AutodeskReviewerInventory
    {
        internal sealed class Group
        {
            public ReviewerGroup Review { get; set; }
            public string TestName { get; set; }
            public string Name { get; set; }
            public ClashResultGroup Source { get; set; }
            public ModelItem[] Elements { get; set; }
            public string[] ElementDetails { get; set; }
            public string[] GridLocations { get; set; }
            public ClashResult[] Results { get; set; }

            public Viewpoint FindSavedViewpoint()
            {
                foreach (var source in new object[] { Source }.Concat(Results.Cast<object>()))
                {
                    var property = source.GetType().GetProperty("Viewpoint");
                    if (property == null) continue;
                    var value = property.GetValue(source, null);
                    if (value is Viewpoint viewpoint) return viewpoint;
                    if (value is SavedViewpoint saved) return saved.Viewpoint;
                }
                return null;
            }
        }

        private readonly Document document;
        public IReadOnlyList<KeyValuePair<Guid, string>> SearchSets { get; }
        private readonly Dictionary<Guid, SelectionSet> sets = new Dictionary<Guid, SelectionSet>();

        public AutodeskReviewerInventory(Document document)
        {
            this.document = document ?? throw new ArgumentNullException(nameof(document));
            var paths = new List<KeyValuePair<Guid, string>>();
            ReadSets(document.SelectionSets.RootItem.Children, "", paths);
            SearchSets = paths.AsReadOnly();
        }

        private void ReadSets(SavedItemCollection items, string parent, List<KeyValuePair<Guid, string>> paths)
        {
            foreach (SavedItem item in items)
            {
                var path = parent + "/" + Uri.EscapeDataString(item.DisplayName ?? "");
                if (item is SelectionSet set && set.HasSearch && set.Guid != Guid.Empty)
                {
                    sets.Add(set.Guid, set);
                    paths.Add(new KeyValuePair<Guid, string>(set.Guid, path));
                }
                else if (item is FolderItem folder)
                    ReadSets(folder.Children, path, paths);
            }
        }

        public IReadOnlyList<Group> ReadGroups(ReviewerPriorityProfile profile)
        {
            if (!ReferenceEquals(document, Autodesk.Navisworks.Api.Application.ActiveDocument))
                throw new InvalidOperationException("Refresh Reviewer for the active document.");
            var priorities = profile.Resolve(SearchSets);
            var matches = new Dictionary<ModelItem, List<Guid>>();
            foreach (var id in sets.Keys)
            {
                foreach (ModelItem item in sets[id].GetSelectedItems(document))
                {
                    if (!matches.TryGetValue(item, out var ids))
                        matches.Add(item, ids = new List<Guid>());
                    ids.Add(id);
                }
            }

            var clash = document.GetClash();
            if (clash == null) return Array.Empty<Group>();
            return Tests(clash.TestsData.Tests).SelectMany(test =>
                test.Children.OfType<ClashResultGroup>().Select(group =>
                {
                    var results = Results(group.Children).ToArray();
                    var elements = results
                        .SelectMany(result => new[] { result.Item1, result.Item2 })
                        .Where(item => item != null).Distinct().ToArray();
                    var classifications = elements.Select(item => new ReviewerClassification(
                        matches.TryGetValue(item, out var ids) ? (IEnumerable<Guid>)ids : Array.Empty<Guid>(),
                        priorities)).ToArray();
                    var descriptions = elements.Select((item, index) =>
                    {
                        var classification = classifications[index];
                        var names = classification.SearchSets.Select(id => sets[id].DisplayName);
                        return item.DisplayName + " — " + (classification.Suggested?.ToString() ?? "Unclassified") +
                            (classification.HasOverlap ? " (overlapping Search Sets)" : "") +
                            (classification.SearchSets.Count > 0 ? ": " + string.Join(", ", names) : "");
                    }).ToArray();
                    return new Group
                    {
                        TestName = test.DisplayName,
                        Name = group.DisplayName,
                        Source = group,
                        Elements = elements,
                        ElementDetails = descriptions,
                        GridLocations = results.Select(result =>
                            document.Grids.ActiveSystem?.ClosestIntersection(result.Center)?.DisplayName)
                            .Where(name => !string.IsNullOrWhiteSpace(name)).Distinct().ToArray(),
                        Results = results,
                        Review = new ReviewerGroup(test.Guid, group.Guid, classifications)
                    };
                })).ToArray();
        }

        private static IEnumerable<ClashTest> Tests(SavedItemCollection items)
        {
            foreach (SavedItem item in items)
            {
                if (item is ClashTest test) yield return test;
                else if (item is ClashTestFolder folder)
                    foreach (var nested in Tests(folder.Children)) yield return nested;
            }
        }

        private static IEnumerable<ClashResult> Results(SavedItemCollection items)
        {
            foreach (SavedItem item in items)
            {
                if (item is ClashResult result) yield return result;
                else if (item is ClashResultGroup group)
                    foreach (var nested in Results(group.Children)) yield return nested;
            }
        }
    }
}
