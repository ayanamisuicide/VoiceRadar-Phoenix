// Offline protocol and embedded resource checks. No Discord connection or audio output.
using System;
using System.IO;
using System.Text;
using System.Media;
static class WindowTest {
    static void Expect(bool ok){if(!ok)throw new Exception("Window check failed");}
    static void Main(){
        int delivered=0;
        using(var server=new LocalView(lines=>{Expect(lines[2]=="R\tЛена\tэфир");delivered++;})){
            string body="VR1\t1\nS\tОфис\t1\nR\tЛена\tэфир";
            string head="POST /view HTTP/1.1\r\nHost: 127.0.0.1:41827\r\nX-VoiceRadar: "+server.Code+"\r\nContent-Length: "+Encoding.UTF8.GetByteCount(body)+"\r\n";
            Func<string,string> read=x=>server.Read(new MemoryStream(Encoding.UTF8.GetBytes(x)));
            Expect(read(head+"\r\n"+body)=="OK");
            Expect(read(head.Replace(server.Code,"invalid")+"\r\n"+body)==null);
            Expect(read(head+"Origin: https://example.com\r\n\r\n"+body)==null);
            Expect(read(head.Replace("127.0.0.1","example.com")+"\r\n"+body)==null);
            Expect(read(head+"Transfer-Encoding: chunked\r\n\r\n"+body)==null);
            Expect(read(head+"\r\n"+body.Substring(0,6))==null);
            Expect(read(head+"\r\n"+body.Replace("R\t","X\t"))==null);
            Expect(delivered==1);
        }
        using(var wav=typeof(RadarWindow).Assembly.GetManifestResourceStream("Chime.wav")){
            Expect(wav!=null && wav.Length>44);
            using(var p=new SoundPlayer(wav)){p.Load();Expect(p.IsLoadCompleted);}
        }
        Console.WriteLine("Window protocol and WAV loading OK");
    }
}
