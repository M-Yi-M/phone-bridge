using System.Text.Json;
using System.Text.Json.Serialization;

namespace PhoneBridge.Ble.Protocol;

public sealed class BridgeCommand
{
    [JsonPropertyName("type")]
    public string Type { get; set; } = string.Empty;

    [JsonPropertyName("deviceId")]
    public string? DeviceId { get; set; }

    [JsonPropertyName("uid")]
    public uint? Uid { get; set; }

    [JsonPropertyName("action")]
    public string? Action { get; set; }

    [JsonPropertyName("handles")]
    public List<string>? Handles { get; set; }

    [JsonPropertyName("requestId")]
    public string? RequestId { get; set; }

    [JsonPropertyName("recipient")]
    public string? Recipient { get; set; }

    [JsonPropertyName("body")]
    public string? Body { get; set; }

    [JsonPropertyName("phoneNumber")]
    public string? PhoneNumber { get; set; }

    [JsonPropertyName("callerName")]
    public string? CallerName { get; set; }
}

public sealed class WireDeviceInfo
{
    [JsonPropertyName("id")]
    public string Id { get; set; } = string.Empty;

    [JsonPropertyName("name")]
    public string Name { get; set; } = string.Empty;

    [JsonPropertyName("platform")]
    public string Platform { get; set; } = "ios";

    [JsonPropertyName("connected")]
    public bool Connected { get; set; }

    [JsonPropertyName("paired")]
    public bool Paired { get; set; } = true;

    [JsonPropertyName("batteryLevel")]
    public int? BatteryLevel { get; set; }

    [JsonPropertyName("lastSeenAt")]
    public string LastSeenAt { get; set; } = DateTime.UtcNow.ToString("O");

    [JsonPropertyName("transport")]
    public string Transport { get; set; } = "ble-ancs";

    [JsonPropertyName("ancsReady")]
    public bool AncsReady { get; set; }
}

public static class JsonRpcWriter
{
    private static readonly object WriteLock = new();
    private static readonly JsonSerializerOptions SerializerOptions = new()
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    public static void Emit(object payload)
    {
        var json = JsonSerializer.Serialize(payload, SerializerOptions);
        lock (WriteLock)
        {
            Console.Out.WriteLine(json);
            Console.Out.Flush();
        }
    }

    public static void EmitLog(string message)
    {
        Emit(new
        {
            type = "log",
            message,
            timestamp = DateTime.UtcNow.ToString("O")
        });
    }

    public static void EmitError(string message, string? deviceId = null)
    {
        Emit(new
        {
            type = "error",
            deviceId,
            message,
            timestamp = DateTime.UtcNow.ToString("O")
        });
    }
}
