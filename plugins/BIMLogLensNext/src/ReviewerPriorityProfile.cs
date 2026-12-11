using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Web.Script.Serialization;

namespace BIMLogLensNext
{
    public sealed class ReviewerPriorityProfile
    {
        public int Version { get; set; } = 1;
        public Dictionary<string, ReviewerPriority> Priorities { get; set; } =
            new Dictionary<string, ReviewerPriority>();

        public IReadOnlyDictionary<Guid, ReviewerPriority> Resolve(
            IEnumerable<KeyValuePair<Guid, string>> searchSets)
        {
            Validate();
            return searchSets.GroupBy(set => set.Value, StringComparer.Ordinal)
                .Where(group => group.Count() == 1 && Priorities.ContainsKey(group.Key))
                .Select(group => group.Single())
                .ToDictionary(set => set.Key, set => Priorities[set.Value]);
        }

        public static ReviewerPriorityProfile Load(string path)
        {
            var profile = new JavaScriptSerializer()
                .Deserialize<ReviewerPriorityProfile>(File.ReadAllText(path));
            if (profile == null) throw new InvalidDataException("Priority profile is empty.");
            profile.Validate();
            return profile;
        }

        public void Save(string path)
        {
            Validate();
            var fullPath = Path.GetFullPath(path);
            var temporaryPath = fullPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllText(temporaryPath, new JavaScriptSerializer().Serialize(this));
                if (File.Exists(fullPath)) File.Replace(temporaryPath, fullPath, null);
                else File.Move(temporaryPath, fullPath);
            }
            finally
            {
                if (File.Exists(temporaryPath)) File.Delete(temporaryPath);
            }
        }

        private void Validate()
        {
            if (Version != 1 || Priorities == null ||
                Priorities.Any(rule => string.IsNullOrWhiteSpace(rule.Key) ||
                    !Enum.IsDefined(typeof(ReviewerPriority), rule.Value)))
                throw new InvalidDataException("Priority profile contains unsupported rules.");
        }
    }
}
