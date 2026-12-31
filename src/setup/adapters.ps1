$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
# DXGI reports dedicated memory as SIZE_T. Win32_VideoController.AdapterRAM
# is a 32-bit value and can give the same reading for 4 GB and 24 GB GPUs.
$source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class FreeCodeAdapters {
    [StructLayout(LayoutKind.Sequential)]
    struct Device {
        public uint Size;
        public Guid ClassGuid;
        public uint Id;
        public IntPtr Reserved;
    }
    [DllImport("setupapi.dll", CharSet=CharSet.Unicode)]
    static extern IntPtr SetupDiGetClassDevs(ref Guid id, string enumerator, IntPtr window, uint flags);
    [DllImport("setupapi.dll")]
    static extern bool SetupDiEnumDeviceInfo(IntPtr devices, uint index, ref Device data);
    [DllImport("setupapi.dll", CharSet=CharSet.Unicode)]
    static extern bool SetupDiGetDeviceRegistryProperty(IntPtr devices, ref Device data, uint property, out uint type, byte[] buffer, uint size, out uint required);
    [DllImport("setupapi.dll")]
    static extern bool SetupDiDestroyDeviceInfoList(IntPtr devices);
    // A linked pair can be exposed by DXGI as a single logical device. Include
    // only present display adapters, never summing the memory of different cards.
    public static List<Card> PhysicalCards() {
        var result = new List<Card>();
        var id = new Guid("4d36e968-e325-11ce-bfc1-08002be10318");
        var devices = SetupDiGetClassDevs(ref id, null, IntPtr.Zero, 2);
        if (devices == new IntPtr(-1)) return result;
        try {
            var device = new Device { Size = (uint)Marshal.SizeOf(typeof(Device)) };
            var key = new byte[512];
            uint type, used;
            for (uint i = 0; i < 32 && SetupDiEnumDeviceInfo(devices, i, ref device); i++) {
                if (!SetupDiGetDeviceRegistryProperty(devices, ref device, 9, out type, key, (uint)key.Length, out used) || type != 1) continue;
                string path = System.Text.Encoding.Unicode.GetString(key, 0, (int)used).TrimEnd('\0');
                using (var driver = Microsoft.Win32.Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\Class\" + path)) {
                    if (driver == null) continue;
                    string name = driver.GetValue("DriverDesc") as string;
                    object mem = driver.GetValue("HardwareInformation.qwMemorySize");
                    if (String.IsNullOrEmpty(name) || !(mem is long) || (long)mem <= 0) continue;
                    result.Add(new Card { name = name, vramBytes = (ulong)(long)mem });
                }
            }
        } finally { SetupDiDestroyDeviceInfoList(devices); }
        return result;
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Desc {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Name;
        public uint Vendor, Device, Subsystem, Revision;
        public UIntPtr Dedicated, DedicatedSystem, Shared;
        public long Luid;
        public uint Flags;
    }
    public sealed class Card {
        public string name;
        public ulong vramBytes;
    }
    [DllImport("d3d12.dll", ExactSpelling = true)]
    private static extern int D3D12CreateDevice(IntPtr adapter, uint minimumLevel, ref Guid iid, IntPtr device);
    public static bool SupportsDirectX12() {
        var iid = new Guid("189819f1-1db6-4b57-be54-1821339b85f7"); // ID3D12Device
        // Null ppDevice checks feature level 11_0 without allocating a device.
        try { return D3D12CreateDevice(IntPtr.Zero, 0xb000, ref iid, IntPtr.Zero) == 1; }
        catch (DllNotFoundException) { return false; }
        catch (EntryPointNotFoundException) { return false; }
    }
    [DllImport("dxgi.dll", ExactSpelling = true)]
    private static extern int CreateDXGIFactory1(ref Guid id, out IntPtr factory);
    [DllImport("vulkan-1.dll", ExactSpelling = true)]
    private static extern int vkEnumerateInstanceVersion(out uint version);
    [DllImport("kernel32.dll")] public static extern bool IsProcessorFeaturePresent(uint feature);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int EnumAdapters1(IntPtr self, uint index, out IntPtr adapter);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    delegate int GetDesc1(IntPtr self, out Desc desc);
    private static Delegate Method(IntPtr obj, int slot, Type type) {
        return Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(Marshal.ReadIntPtr(obj), slot * IntPtr.Size), type);
    }
    public static string Vulkan() {
        try {
            uint v;
            if (vkEnumerateInstanceVersion(out v) == 0) return (v >> 22) + "." + ((v >> 12) & 1023) + "." + (v & 4095);
        } catch (EntryPointNotFoundException) { return "1.0"; }
          catch (DllNotFoundException) {}
        return "";
    }
    public static List<Card> Scan() {
        var result = new List<Card>();
        var id = new Guid("770aae78-f26f-4dba-a829-253c83d1b387"); // IDXGIFactory1
        IntPtr factory;
        Marshal.ThrowExceptionForHR(CreateDXGIFactory1(ref id, out factory));
        try {
            var next = (EnumAdapters1)Method(factory, 12, typeof(EnumAdapters1));
            for (uint i = 0; i < 32; i++) {
                IntPtr adapter;
                if (next(factory, i, out adapter) != 0) break;
                try {
                    var description = (GetDesc1)Method(adapter, 10, typeof(GetDesc1));
                    Desc d;
                    if (description(adapter, out d) == 0 && (d.Flags & 3) == 0) {
                        result.Add(new Card { name = d.Name, vramBytes = d.Dedicated.ToUInt64() });
                    }
                } finally { Marshal.Release(adapter); }
            }
        } finally { Marshal.Release(factory); }
        return result;
    }
}
'@
$cards = @()
$avx2 = $null
$vulkan = ''
$d3d12 = $false
try {
    Add-Type -TypeDefinition $source
    $cards = @([FreeCodeAdapters]::Scan())
    $avx2 = [FreeCodeAdapters]::IsProcessorFeaturePresent(40)
    $vulkan = [FreeCodeAdapters]::Vulkan()
    $d3d12 = [FreeCodeAdapters]::SupportsDirectX12()
    $physical = @([FreeCodeAdapters]::PhysicalCards())
    if ($physical.Count -ge $cards.Count) { $cards = $physical }
} catch {}
if (-not $cards.Count) {
    try {
        $cards = @(Get-CimInstance -ClassName Win32_VideoController -OperationTimeoutSec 4 | Where-Object { $_.Status -eq 'OK' } |
            ForEach-Object { @{name = $_.Name; vramBytes = [uint64]$_.AdapterRAM} })
    } catch {}
}
@{gpus = $cards; avx2 = $avx2; vulkan = $vulkan; d3d12 = $d3d12} | ConvertTo-Json -Compress -Depth 4
