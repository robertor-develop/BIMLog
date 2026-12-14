using System;
using System.Collections.Generic;
using System.Linq;

namespace BIMLogLensNext
{
    public enum ReviewerPriority { P1 = 1, P2, P3, P4, P5 }

    public sealed class ReviewerClassification
    {
        public IReadOnlyList<Guid> SearchSets { get; }
        public ReviewerPriority? Suggested { get; }
        public bool IsUnclassified => !Suggested.HasValue;
        public bool HasOverlap => SearchSets.Count > 1;

        public ReviewerClassification(IEnumerable<Guid> matches,
            IReadOnlyDictionary<Guid, ReviewerPriority> configuredPriorities)
        {
            SearchSets = Array.AsReadOnly(matches.Where(id => id != Guid.Empty)
                .Distinct().OrderBy(id => id).ToArray());
            Suggested = SearchSets.Where(configuredPriorities.ContainsKey)
                .Select(id => configuredPriorities[id])
                .Where(priority => Enum.IsDefined(typeof(ReviewerPriority), priority))
                .OrderBy(priority => priority).Select(priority => (ReviewerPriority?)priority)
                .FirstOrDefault();
        }
    }

    public sealed class ReviewerGroup
    {
        public Guid TestId { get; }
        public Guid GroupId { get; }
        public ReviewerPriority? Suggested { get; }
        public ReviewerPriority? Approved { get; set; }
        public int? Rank { get; set; }
        public bool Reviewed { get; set; }
        public string Notes { get; set; }
        public string LensIssueId { get; set; }
        public ReviewerPriority? EffectivePriority => Approved ?? Suggested;

        public ReviewerGroup(Guid testId, Guid groupId, IEnumerable<ReviewerClassification> elements)
        {
            if (testId == Guid.Empty || groupId == Guid.Empty)
                throw new ArgumentException("A clash test and group must both have stable identifiers.");
            TestId = testId;
            GroupId = groupId;
            Suggested = elements.Select(element => element.Suggested)
                .Where(priority => priority.HasValue).OrderBy(priority => priority).FirstOrDefault();
        }
    }

    public static class ReviewerRanking
    {
        public const int DefaultSelectionCount = 30;

        public static IReadOnlyList<ReviewerGroup> SelectTop(IEnumerable<ReviewerGroup> groups,
            int count = DefaultSelectionCount, Guid? testId = null)
        {
            if (count < 1) throw new ArgumentOutOfRangeException(nameof(count));
            var eligible = groups.Where(group => !testId.HasValue || group.TestId == testId.Value)
                .GroupBy(group => new { group.TestId, group.GroupId })
                .Where(identity => identity.Count() == 1)
                .Select(identity => identity.Single());
            return eligible.Where(group => string.IsNullOrEmpty(group.LensIssueId))
                .OrderBy(group => (int?)group.EffectivePriority ?? int.MaxValue)
                .ThenBy(group => group.Rank ?? int.MaxValue)
                .ThenBy(group => group.TestId).ThenBy(group => group.GroupId)
                .Take(count).ToArray();
        }
    }
}
