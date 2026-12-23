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
            // Exercise the same parser as the local listener without a running client.
            var key=new string('C',32)+new string('D',32);
            typeof(LocalView).GetField("voiceKey",System.Reflection.BindingFlags.Instance|System.Reflection.BindingFlags.NonPublic).SetValue(server,key);
            Func<string,string,string,string> vr=(route,secret,data)=>read("POST /"+route+" HTTP/1.1\r\nHost: 127.0.0.1:41827\r\nX-VoiceRadar: "+secret+"\r\nContent-Length: "+data.Length+"\r\n\r\n"+data);
            Func<string,string> poll=account=>vr("voice",key.Substring(0,32),"poll "+account);
            Func<string,string> orderVoice=data=>vr("order",server.Code,data);
            string proof=key.Substring(32);
            Expect(orderVoice("111 join 10 20 20 0")=="offline");
            Expect(vr("voice","wrong","poll 1")==null);
            Expect(poll("111")==proof && server.VoiceOnline);
            Expect(orderVoice("2 join 10 20 20 0")=="offline");
            Expect(orderVoice("111 join 10 20 20 0")=="queued");
            Expect(orderVoice("111 join 10 21 21 0")=="busy");
            Expect(poll("111")==proof+" join 10 20 20 0");
            Expect(poll("111")==proof);
            Expect(vr("voice",key.Substring(0,32),"ok 111")==proof);
            Expect(orderVoice("111 status")=="ok");
            Expect(orderVoice("111 join 10 21 21 0")=="queued");
            Expect(poll("2")==proof && poll("111")==proof);
            Expect(orderVoice("111 join 10 21 21 0")=="queued");
            server.Expire();
            Expect(poll("111")==proof);
            Func<string,string> post=data=>read(head.Substring(0,head.IndexOf("Content-Length"))+"Content-Length: "+Encoding.UTF8.GetByteCount(data)+"\r\n\r\n"+data);
            string start="VR1\t1\nS\tV2\t1\nR\tЛена\tэфир\nW\t";
            Expect(post(start+"=")=="FULL");
            Expect(post(start.Replace("R\t","X\t")+"{}")==null);
            Expect(post(start+"=")=="FULL");
            Expect(post(start+"{}")=="OK2");
            Expect(vr("voice",key.Substring(0,32),"poll2 111")==proof+" probe");
            Expect(vr("voice",key.Substring(0,32),"probe-unsupported 111")==proof);
            Expect(server.VoiceProbe=="unsupported");
            string health="GET /health HTTP/1.1\r\nHost: 127.0.0.1:41827\r\nX-VoiceRadar: "+server.Code+"\r\n\r\n";
            Expect(read(health)=="js-ok bridge-online unsupported");
            Expect(read(health.Replace(server.Code,"bad"))==null);
            var caps=health.Replace("/health","/capabilities");
            Expect(read(caps.Replace(server.Code,"wrong"))==null);
            Expect(post(start+"{\"rev\":1,\"model\":{\"selfVoice\":true,\"nativeVoiceState\":false,\"subscriptionHook\":true,\"bulkSeen\":1,\"addedGuilds\":8,\"private\":123}}")=="OK2");
            Expect(read(caps)=="controls=true state=false subscriptions=true frames=1 requests=8");
            Expect(vr("voice",key.Substring(0,32),"poll2 111")==proof);
            Expect(orderVoice("111 join 10 21 21 0")=="queued");
            Expect(poll("111")==proof+" join 10 21 21 0");
            Expect(vr("voice",key.Substring(0,32),"engine 111")==proof);
            Expect(orderVoice("111 status")=="engine");
            server.Queue("action:1");
            Expect(post(start+"=")=="OK action%3A1");
            Expect(post(start+"=")=="OK2");
            server.Background=true;
            Expect(post(start+"=")=="OK2");
            Expect(post(start.Replace("V2\t1","V2\tB")+"=")=="HIDDEN");
            server.Background=false;
            server.Expire();
            Expect(post(start+"=")=="FULL");
        }
        using(var wav=typeof(RadarWindow).Assembly.GetManifestResourceStream("Chime.wav")){
            Expect(wav!=null && wav.Length>44);
            using(var p=new SoundPlayer(wav)){p.Load();Expect(p.IsLoadCompleted);}
        }
        Console.WriteLine("Window protocol and WAV loading OK");
    }
}
