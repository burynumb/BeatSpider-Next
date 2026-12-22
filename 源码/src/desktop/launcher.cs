using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

// Small Windows launcher: all runtime dependencies stay in 程序/.
// Resolve from this executable, so the entire folder can be moved together.
internal static class Launcher
{
    [STAThread]
    private static void Main()
    {
        var root = AppDomain.CurrentDomain.BaseDirectory;
        var programDirectory = Path.Combine(root, "程序");
        var executable = Path.Combine(programDirectory, "BeatSpider新版.exe");
        if (!File.Exists(executable))
        {
            MessageBox.Show("程序文件缺失。请保留完整的新版文件夹，并确认“程序”文件夹仍在启动入口旁边。", "BeatSpider 新版", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return;
        }
        try
        {
            Process.Start(new ProcessStartInfo { FileName = executable, WorkingDirectory = programDirectory, UseShellExecute = true });
        }
        catch (Exception error)
        {
            MessageBox.Show("启动失败：" + error.Message, "BeatSpider 新版", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
