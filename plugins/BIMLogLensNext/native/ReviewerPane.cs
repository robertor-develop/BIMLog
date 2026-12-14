using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using Autodesk.Navisworks.Api.Plugins;
using Navisworks = Autodesk.Navisworks.Api.Application;

namespace BIMLogLensNext.Native
{
    [Plugin("BIMLogReviewerPane", "IgniteSmart", DisplayName = "BIMLOG Reviewer")]
    [DockPanePlugin(650, 600, MinimumWidth = 360, MinimumHeight = 320)]
    public sealed class ReviewerPane : DockPanePlugin
    {
        public override Control CreateControlPane() => new ReviewerControl();
        public override void DestroyControlPane(Control pane) => pane.Dispose();
    }

    [Plugin("BIMLogReviewer", "IgniteSmart", DisplayName = "BIMLOG Reviewer")]
    [AddInPlugin(AddInLocation.AddIn)]
    public sealed class ReviewerCommand : AddInPlugin
    {
        public override int Execute(params string[] parameters)
        {
            var record = Navisworks.Plugins.FindPlugin("BIMLogReviewerPane.IgniteSmart") as DockPanePluginRecord;
            if (record == null || !record.IsEnabled) return 1;
            var pane = (DockPanePlugin)(record.LoadedPlugin ?? record.LoadPlugin());
            pane.Visible = true;
            pane.ActivatePane();
            return 0;
        }
    }

    internal sealed class ReviewerControl : UserControl
    {
        private readonly TabControl tabs = new TabControl { Dock = DockStyle.Fill };
        private readonly DataGridView sets = Grid(false);
        private readonly DataGridView groups = Grid(true);
        private readonly ListBox selectedGroups = new ListBox { Dock = DockStyle.Fill };
        private readonly NumericUpDown quantity = new NumericUpDown { Minimum = 1, Maximum = 10000, Value = 30 };
        private readonly TextBox filter = new TextBox { Width = 160 };
        private readonly Label status = new Label { Dock = DockStyle.Bottom, Height = 32 };
        private readonly HashSet<ReviewerGroup> selection = new HashSet<ReviewerGroup>();
        private AutodeskReviewerInventory inventory;
        private Autodesk.Navisworks.Api.Document document;
        private IReadOnlyList<AutodeskReviewerInventory.Group> rows = Array.Empty<AutodeskReviewerInventory.Group>();
        private string ProfilePath => Path.Combine(LensNextNativeConfig.ConfigDirectory, "reviewer-priorities.json");

        public ReviewerControl()
        {
            Controls.Add(tabs);
            Controls.Add(status);
            sets.Columns.Add("name", "Search Set");
            sets.Columns[0].ReadOnly = true;
            sets.Columns.Add(PriorityColumn("Default priority"));
            groups.Columns.Add(new DataGridViewCheckBoxColumn { HeaderText = "Select" });
            groups.Columns.Add("test", "Test");
            groups.Columns.Add("group", "Clash group");
            groups.Columns.Add("suggested", "Suggested");
            groups.Columns.Add(PriorityColumn("Approved"));
            groups.Columns.Add("rank", "Rank");
            groups.Columns.Add(new DataGridViewCheckBoxColumn { HeaderText = "Reviewed" });
            groups.Columns.Add("notes", "Notes");
            groups.Columns.Add("elements", "Elements in conflict");
            groups.Columns[8].ReadOnly = true;
            groups.Columns.Add("grid", "Nearest gridlines");
            groups.Columns[9].ReadOnly = true;
            for (int i = 1; i <= 3; i++) groups.Columns[i].ReadOnly = true;
            AddTab("Search Set Priorities", sets, Action("Refresh model", RefreshModel), Action("Save configuration", Save));
            AddTab("Clash Group Review", groups, new Label { Text = "Test or group", AutoSize = true }, filter,
                quantity, Action("Select top", SelectTop), Action("Show in viewport", ShowElements));
            var openDraft = new Button { Text = "Open Lens issue draft", AutoSize = true };
            openDraft.Click += async (_, __) =>
            {
                try { await OpenLensDraft(); }
                catch (Exception error) { status.Text = error.Message; }
            };
            AddTab("Import to Lens", selectedGroups, Action("Remove selected", RemoveSelected), openDraft);
            filter.TextChanged += (_, __) => RenderGroups();
            tabs.SelectedIndexChanged += (_, __) => RenderSelection();
            groups.CurrentCellDirtyStateChanged += (_, __) =>
            {
                if (groups.IsCurrentCellDirty) groups.CommitEdit(DataGridViewDataErrorContexts.Commit);
            };
            groups.CellValueChanged += (_, e) => SaveRow(e.RowIndex);
            Load += (_, __) => Run(RefreshModel);
        }

        private static DataGridView Grid(bool editable) => new DataGridView
        {
            Dock = DockStyle.Fill, AllowUserToAddRows = false, AllowUserToDeleteRows = false,
            AutoSizeColumnsMode = DataGridViewAutoSizeColumnsMode.Fill,
            SelectionMode = DataGridViewSelectionMode.FullRowSelect, MultiSelect = false,
            EditMode = editable ? DataGridViewEditMode.EditOnEnter : DataGridViewEditMode.EditOnKeystrokeOrF2
        };

        private static DataGridViewComboBoxColumn PriorityColumn(string title)
        {
            var column = new DataGridViewComboBoxColumn { HeaderText = title };
            column.Items.Add("");
            foreach (var value in Enum.GetNames(typeof(ReviewerPriority))) column.Items.Add(value);
            return column;
        }

        private Button Action(string title, Action action)
        {
            var button = new Button { Text = title, AutoSize = true };
            button.Click += (_, __) => Run(action);
            return button;
        }

        private void Run(Action action)
        {
            try { action(); }
            catch (Exception error) { status.Text = error.Message; }
        }

        private void AddTab(string title, Control content, params Control[] actions)
        {
            var page = new TabPage(title);
            var bar = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true };
            bar.Controls.AddRange(actions);
            page.Controls.Add(content);
            page.Controls.Add(bar);
            tabs.TabPages.Add(page);
        }

        private void RefreshModel()
        {
            var active = Navisworks.ActiveDocument;
            if (!ReferenceEquals(document, active))
            {
                rows = Array.Empty<AutodeskReviewerInventory.Group>();
                selection.Clear();
            }
            document = active;
            if (document == null || document.IsClear) throw new InvalidOperationException("Open a model to review clash groups.");
            inventory = new AutodeskReviewerInventory(document);
            var profile = File.Exists(ProfilePath) ? ReviewerPriorityProfile.Load(ProfilePath) : new ReviewerPriorityProfile();
            sets.Rows.Clear();
            foreach (var set in inventory.SearchSets)
            {
                var index = sets.Rows.Add(Uri.UnescapeDataString(set.Value),
                    profile.Priorities.TryGetValue(set.Value, out var priority) ? priority.ToString() : "");
                sets.Rows[index].Tag = set.Value;
            }
            ReadGroups(profile);
        }

        private void Save()
        {
            sets.EndEdit();
            var profile = new ReviewerPriorityProfile();
            foreach (DataGridViewRow row in sets.Rows)
                if (Enum.TryParse(Convert.ToString(row.Cells[1].Value), out ReviewerPriority priority))
                    profile.Priorities.Add((string)row.Tag, priority);
            Directory.CreateDirectory(LensNextNativeConfig.ConfigDirectory);
            profile.Save(ProfilePath);
            ReadGroups(profile);
        }

        private void ReadGroups(ReviewerPriorityProfile profile)
        {
            var previous = rows.GroupBy(row => GroupKey(row.Review))
                .Where(group => group.Count() == 1).ToDictionary(group => group.Key, group => group.Single().Review);
            var current = inventory.ReadGroups(profile);
            var previouslySelected = new HashSet<ReviewerGroup>(selection);
            selection.Clear();
            foreach (var group in current.GroupBy(row => GroupKey(row.Review)).Where(group => group.Count() == 1))
            {
                if (!previous.TryGetValue(group.Key, out var saved)) continue;
                var review = group.Single().Review;
                review.Approved = saved.Approved;
                review.Rank = saved.Rank;
                review.Reviewed = saved.Reviewed;
                review.Notes = saved.Notes;
                review.LensIssueId = saved.LensIssueId;
                if (previouslySelected.Contains(saved)) selection.Add(review);
            }
            rows = current;
            RenderGroups();
            RenderSelection();
            status.Text = rows.Count + " existing clash groups loaded.";
        }

        private static Tuple<Guid, Guid> GroupKey(ReviewerGroup group) =>
            Tuple.Create(group.TestId, group.GroupId);

        private IEnumerable<AutodeskReviewerInventory.Group> VisibleRows() => rows.Where(row =>
            (row.TestName + " " + row.Name).IndexOf(filter.Text, StringComparison.OrdinalIgnoreCase) >= 0);

        private void RenderGroups()
        {
            groups.Rows.Clear();
            foreach (var row in VisibleRows().OrderBy(row => row.Review.EffectivePriority ?? (ReviewerPriority)6)
                .ThenBy(row => row.Review.Rank ?? int.MaxValue))
            {
                var review = row.Review;
                var index = groups.Rows.Add(selection.Contains(review), row.TestName, row.Name,
                    review.Suggested?.ToString() ?? "Unclassified", review.Approved?.ToString() ?? "",
                    review.Rank, review.Reviewed, review.Notes,
                    string.Join("; ", row.ElementDetails),
                    row.GridLocations.Length == 0 ? "Unavailable" : string.Join(", ", row.GridLocations));
                groups.Rows[index].Tag = row;
            }
        }

        private void SaveRow(int index)
        {
            if (index < 0 || !(groups.Rows[index].Tag is AutodeskReviewerInventory.Group row)) return;
            var cells = groups.Rows[index].Cells;
            if (Equals(cells[0].Value, true)) selection.Add(row.Review);
            else selection.Remove(row.Review);
            row.Review.Approved = Enum.TryParse(Convert.ToString(cells[4].Value), out ReviewerPriority priority)
                ? (ReviewerPriority?)priority : null;
            row.Review.Rank = int.TryParse(Convert.ToString(cells[5].Value), out var rank) && rank > 0 ? (int?)rank : null;
            row.Review.Reviewed = Equals(cells[6].Value, true);
            row.Review.Notes = Convert.ToString(cells[7].Value);
        }

        private void SelectTop()
        {
            groups.EndEdit();
            selection.Clear();
            selection.UnionWith(ReviewerRanking.SelectTop(VisibleRows().Select(row => row.Review), (int)quantity.Value));
            RenderGroups();
        }

        private void ShowElements()
        {
            if (!ReferenceEquals(document, Navisworks.ActiveDocument))
                throw new InvalidOperationException("Refresh Reviewer for the active document.");
            if (groups.CurrentRow?.Tag is AutodeskReviewerInventory.Group row)
                ShowElements(row);
        }

        private void ShowElements(AutodeskReviewerInventory.Group row)
        {
            {
                var items = new Autodesk.Navisworks.Api.ModelItemCollection();
                items.AddRange(row.Elements);
                document.CurrentSelection.CopyFrom(items);
                var viewpoint = row.FindSavedViewpoint();
                if (viewpoint != null) document.CurrentViewpoint.CopyFrom(viewpoint);
                status.Text = viewpoint == null
                    ? "Clash elements selected. No saved clash viewpoint is available."
                    : "Saved clash viewpoint restored.";
            }
        }

        private async System.Threading.Tasks.Task OpenLensDraft()
        {
            if (!(selectedGroups.SelectedItem is SelectedRow selected))
                throw new InvalidOperationException("Choose a clash group in the import list.");
            if (!ReferenceEquals(document, Navisworks.ActiveDocument))
                throw new InvalidOperationException("Refresh Reviewer for the active document.");
            var row = selected.Group;
            if (!row.Review.EffectivePriority.HasValue)
                throw new InvalidOperationException("Approve a priority for this unclassified group.");
            if (row.FindSavedViewpoint() == null)
                throw new InvalidOperationException("This clash group has no accessible saved viewpoint.");
            var record = Navisworks.Plugins.FindPlugin("BIMLogLensNext.IgniteSmart") as DockPanePluginRecord;
            if (record == null || !record.IsEnabled)
                throw new InvalidOperationException("The Lens Next pane is unavailable.");
            var pane = (BIMLogLensNextDockPanePlugin)(record.LoadedPlugin ?? record.LoadPlugin());
            ShowElements(row);
            var note = row.TestName + " / " + row.Name + Environment.NewLine + row.Review.Notes;
            if (!string.IsNullOrEmpty(row.Review.LensIssueId))
                throw new InvalidOperationException("This clash group is already linked to Lens issue #" + row.Review.LensIssueId + ".");
            var sourceDocument = document;
            await pane.PrepareReviewerDraft(row.Review.GroupId, note.Trim(), (int)row.Review.EffectivePriority.Value, issue =>
            {
                if (IsDisposed || !ReferenceEquals(sourceDocument, document)) return;
                var current = rows.SingleOrDefault(candidate => GroupKey(candidate.Review).Equals(GroupKey(row.Review)));
                if (current == null) return;
                current.Review.LensIssueId = issue.ToString(System.Globalization.CultureInfo.InvariantCulture);
                selection.Remove(current.Review);
                RenderSelection();
                RenderGroups();
                status.Text = "Imported to Lens issue #" + current.Review.LensIssueId + ".";
            });
            status.Text = "Review and confirm the issue in Lens Next.";
        }

        private void RenderSelection()
        {
            selectedGroups.Items.Clear();
            foreach (var row in rows.Where(row => selection.Contains(row.Review)))
                selectedGroups.Items.Add(new SelectedRow(row));
        }

        private void RemoveSelected()
        {
            if (selectedGroups.SelectedItem is SelectedRow item) selection.Remove(item.Group.Review);
            RenderSelection();
            RenderGroups();
        }

        private sealed class SelectedRow
        {
            public AutodeskReviewerInventory.Group Group { get; }
            public SelectedRow(AutodeskReviewerInventory.Group group) => Group = group;
            public override string ToString() => Group.TestName + " / " + Group.Name + " — " + Group.Review.EffectivePriority;
        }
    }
}
