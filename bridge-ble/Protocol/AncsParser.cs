using System.Buffers.Binary;
using System.Text;

namespace PhoneBridge.Ble.Protocol;

public enum AncsEventId : byte
{
    NotificationAdded = 0,
    NotificationModified = 1,
    NotificationRemoved = 2
}

[Flags]
public enum AncsEventFlags : byte
{
    None = 0,
    Silent = 1 << 0,
    Important = 1 << 1,
    PreExisting = 1 << 2,
    PositiveAction = 1 << 3,
    NegativeAction = 1 << 4
}

public enum AncsCategoryId : byte
{
    Other = 0,
    IncomingCall = 1,
    MissedCall = 2,
    Voicemail = 3,
    Social = 4,
    Schedule = 5,
    Email = 6,
    News = 7,
    HealthAndFitness = 8,
    BusinessAndFinance = 9,
    Location = 10,
    Entertainment = 11
}

public enum AncsNotificationAttributeId : byte
{
    AppIdentifier = 0,
    Title = 1,
    Subtitle = 2,
    Message = 3,
    MessageSize = 4,
    Date = 5,
    PositiveActionLabel = 6,
    NegativeActionLabel = 7
}

public enum AncsActionId : byte
{
    Positive = 0,
    Negative = 1
}

public sealed record AncsNotificationSourceEvent(
    AncsEventId EventId,
    AncsEventFlags EventFlags,
    AncsCategoryId CategoryId,
    byte CategoryCount,
    uint NotificationUid
);

public sealed record AncsNotificationDetails(
    uint NotificationUid,
    string AppId,
    string Title,
    string Subtitle,
    string Message,
    string Date,
    string? PositiveActionLabel,
    string? NegativeActionLabel
);

public static class AncsParser
{
    public static readonly Guid AncsServiceUuid = Guid.Parse("7905F431-B5CE-4E99-A40F-4B1E122D00D0");
    public static readonly Guid NotificationSourceUuid = Guid.Parse("9FBF120D-6301-42D9-8C58-25E699A21DBD");
    public static readonly Guid ControlPointUuid = Guid.Parse("69D1D8F3-45E1-49A8-9821-9BBDFDAAD9D9");
    public static readonly Guid DataSourceUuid = Guid.Parse("22EAC6E9-24D6-4BB5-BE44-B36ACE7C7BFB");

    public static readonly Guid BatteryServiceUuid = Guid.Parse("0000180F-0000-1000-8000-00805F9B34FB");
    public static readonly Guid BatteryLevelCharUuid = Guid.Parse("00002A19-0000-1000-8000-00805F9B34FB");

    public static bool TryParseNotificationSource(ReadOnlySpan<byte> data, out AncsNotificationSourceEvent? evt)
    {
        if (data.Length < 8)
        {
            evt = null;
            return false;
        }

        var eventId = (AncsEventId)data[0];
        var flags = (AncsEventFlags)data[1];
        var categoryId = (AncsCategoryId)data[2];
        var categoryCount = data[3];
        var uid = BinaryPrimitives.ReadUInt32LittleEndian(data.Slice(4, 4));

        evt = new AncsNotificationSourceEvent(eventId, flags, categoryId, categoryCount, uid);
        return true;
    }

    public static byte[] BuildGetNotificationAttributesRequest(uint notificationUid, ushort maxMessageBytes = 512)
    {
        using var ms = new MemoryStream();
        ms.WriteByte(0x00); // CommandIDGetNotificationAttributes

        Span<byte> uidBytes = stackalloc byte[4];
        BinaryPrimitives.WriteUInt32LittleEndian(uidBytes, notificationUid);
        ms.Write(uidBytes);

        // AppIdentifier (no max length)
        ms.WriteByte((byte)AncsNotificationAttributeId.AppIdentifier);

        // Title (max 128 bytes)
        WriteAttrWithMaxLen(ms, AncsNotificationAttributeId.Title, 128);
        // Subtitle (max 128 bytes)
        WriteAttrWithMaxLen(ms, AncsNotificationAttributeId.Subtitle, 128);
        // Message (maxMessageBytes)
        WriteAttrWithMaxLen(ms, AncsNotificationAttributeId.Message, maxMessageBytes);
        // Date (no max length)
        ms.WriteByte((byte)AncsNotificationAttributeId.Date);

        return ms.ToArray();
    }

    public static byte[] BuildPerformNotificationActionRequest(uint notificationUid, AncsActionId actionId)
    {
        var buffer = new byte[6];
        buffer[0] = 0x02; // CommandIDPerformNotificationAction
        BinaryPrimitives.WriteUInt32LittleEndian(buffer.AsSpan(1, 4), notificationUid);
        buffer[5] = (byte)actionId;
        return buffer;
    }

    public static string CategoryToWireName(AncsCategoryId category) => category switch
    {
        AncsCategoryId.IncomingCall => "incoming_call",
        AncsCategoryId.MissedCall => "missed_call",
        AncsCategoryId.Voicemail => "voicemail",
        AncsCategoryId.Social => "social",
        AncsCategoryId.Schedule => "schedule",
        AncsCategoryId.Email => "email",
        AncsCategoryId.News => "news",
        AncsCategoryId.HealthAndFitness => "health_fitness",
        AncsCategoryId.BusinessAndFinance => "business_finance",
        AncsCategoryId.Location => "location",
        AncsCategoryId.Entertainment => "entertainment",
        _ => "other"
    };

    private static void WriteAttrWithMaxLen(MemoryStream ms, AncsNotificationAttributeId attr, ushort maxLen)
    {
        ms.WriteByte((byte)attr);
        Span<byte> lenBytes = stackalloc byte[2];
        BinaryPrimitives.WriteUInt16LittleEndian(lenBytes, maxLen);
        ms.Write(lenBytes);
    }
}

/// <summary>
/// Reassembles ANCS Data Source TLV chunks that may span multiple BLE packets.
/// </summary>
public sealed class AncsDataAssembler
{
    private readonly List<byte> _buffer = new();
    private readonly int _expectedAttributeCount;

    public AncsDataAssembler(int expectedAttributeCount = 5)
    {
        _expectedAttributeCount = expectedAttributeCount;
    }

    public void Reset() => _buffer.Clear();

    public bool TryAppendAndParse(ReadOnlySpan<byte> chunk, out AncsNotificationDetails? details)
    {
        foreach (var b in chunk)
        {
            _buffer.Add(b);
        }

        details = null;
        if (_buffer.Count < 5) return false;

        // CommandID must be 0x00 (GetNotificationAttributes)
        if (_buffer[0] != 0x00)
        {
            _buffer.Clear();
            return false;
        }

        var span = _buffer.ToArray().AsSpan();
        uint uid = BinaryPrimitives.ReadUInt32LittleEndian(span.Slice(1, 4));
        int offset = 5;

        var attrs = new Dictionary<AncsNotificationAttributeId, string>();
        while (offset < span.Length && attrs.Count < _expectedAttributeCount)
        {
            if (offset + 3 > span.Length)
            {
                return false; // wait for more packets
            }

            var attrId = (AncsNotificationAttributeId)span[offset];
            ushort len = BinaryPrimitives.ReadUInt16LittleEndian(span.Slice(offset + 1, 2));
            if (offset + 3 + len > span.Length)
            {
                return false; // wait for more packets
            }

            string value = len > 0
                ? Encoding.UTF8.GetString(span.Slice(offset + 3, len))
                : string.Empty;

            attrs[attrId] = value;
            offset += 3 + len;
        }

        if (attrs.Count < _expectedAttributeCount)
        {
            return false;
        }

        details = new AncsNotificationDetails(
            NotificationUid: uid,
            AppId: attrs.GetValueOrDefault(AncsNotificationAttributeId.AppIdentifier, string.Empty),
            Title: attrs.GetValueOrDefault(AncsNotificationAttributeId.Title, string.Empty),
            Subtitle: attrs.GetValueOrDefault(AncsNotificationAttributeId.Subtitle, string.Empty),
            Message: attrs.GetValueOrDefault(AncsNotificationAttributeId.Message, string.Empty),
            Date: attrs.GetValueOrDefault(AncsNotificationAttributeId.Date, string.Empty),
            PositiveActionLabel: NullIfEmpty(attrs.GetValueOrDefault(AncsNotificationAttributeId.PositiveActionLabel)),
            NegativeActionLabel: NullIfEmpty(attrs.GetValueOrDefault(AncsNotificationAttributeId.NegativeActionLabel))
        );

        _buffer.RemoveRange(0, offset);
        return true;
    }

    private static string? NullIfEmpty(string? value) =>
        string.IsNullOrWhiteSpace(value) ? null : value;
}
