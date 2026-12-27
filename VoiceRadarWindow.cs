// SPDX-License-Identifier: GPL-3.0-or-later
using System;
using System.IO;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;
using System.Drawing;
using System.Windows.Forms;
using System.Media;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Collections.Generic;

[assembly: System.Reflection.AssemblyVersion(Release.Version)]
[assembly: System.Reflection.AssemblyInformationalVersion(Release.Version)]
static class Release {
    public const string Version="3.2.0";
}

sealed class LocalView : IDisposable {
    readonly TcpListener listener=new TcpListener(IPAddress.Loopback,41827);
    readonly Action<string[]> accept;
    public readonly string Code;
    volatile bool closed, received;
    public volatile bool Background;
    string pending;
    long queued;
    public void Queue(string value){
        if(value.Length>4096)return;
        lock(this){pending=value;queued=DateTime.UtcNow.Ticks;}
    }
    public void Clear(){lock(this)pending=null;}
    public void Expire(){Clear();lock(this){order=null;result=null;}received=false;}
    string voiceKey, voiceAccount, order, result;
    long voiceSeen, issued, lastProbe;
    volatile string capabilities="unknown";
    string probe="unknown";
    public string VoiceProbe { get {lock(this)return probe;} }
    public void Probe(){lock(this)lastProbe=0;}
    public bool VoiceOnline {get {lock(this){long age=DateTime.UtcNow.Ticks-voiceSeen;return age>=0 && age<TimeSpan.TicksPerSecond*3;}}}
    string Voice(string path,string key,string text){
        long now=DateTime.UtcNow.Ticks;
        var a=text.Split(' ');
        lock(this){
            if(path=="POST /voice HTTP/1.1"){
                if(voiceKey==null || key!=voiceKey.Substring(0,32) || a.Length!=2 ||
                   !System.Text.RegularExpressions.Regex.IsMatch(a[1],"^[1-9][0-9]{0,19}$"))return null;
                string proof=voiceKey.Substring(32);
                if(a[0]=="poll" || a[0]=="poll2"){
                    if(voiceAccount!=a[1]){order=null;result=null;probe="unknown";lastProbe=0;}
                    voiceAccount=a[1];voiceSeen=now;
                    if(order==null){
                        if(a[0]=="poll2" && received && (lastProbe==0 || now-lastProbe>TimeSpan.TicksPerMinute*2)){
                            lastProbe=now;return proof+" probe";
                        }
                        return proof;
                    }
                    string item=order;order=null;
                    if(now-issued<0 || now-issued>TimeSpan.TicksPerSecond*2)return proof;
                    return proof+" "+item;
                }
                if(voiceAccount!=a[1])return null;
                if(new[]{"probe-connected","probe-disconnected","probe-engine","probe-unsupported","probe-invalid"}.Contains(a[0])){
                    probe=a[0].Substring(6);return proof;
                }
                if(result!="pending" || order!=null || !new[]{"ok","error","invalid","changed","account","engine","disconnected","unsupported"}.Contains(a[0]))return null;
                result=a[0];return proof;
            }
            if(key!=Code || path!="POST /order HTTP/1.1" ||
               !System.Text.RegularExpressions.Regex.IsMatch(text,@"^[1-9][0-9]{0,19} (status|((join|mute|volume|video) [1-9][0-9]{0,19} [1-9][0-9]{0,19} [1-9][0-9]{0,19} [0-9]{1,3}))\z"))return null;
            if(voiceAccount!=a[0] || now<voiceSeen || now-voiceSeen>TimeSpan.TicksPerSecond*3)return "offline";
            if(a[1]=="status")return result??"ready";
            if(result=="pending" && now-issued<TimeSpan.TicksPerSecond*2)return "busy";
            order=text.Substring(a[0].Length+1);issued=now;result="pending";return "queued";
        }
    }

    public LocalView(Action<string[]> accept) {
        this.accept=accept;
        var vk=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"voice.key");
        if(File.Exists(vk)){
            string k=File.ReadAllText(vk).Trim();
            if(System.Text.RegularExpressions.Regex.IsMatch(k,"^[0-9A-F]{64}$"))voiceKey=k;
        }
        Code=File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"window.key")).Trim();
        if(!System.Text.RegularExpressions.Regex.IsMatch(Code,"^[A-F0-9]{64}$"))throw new InvalidDataException();
    }
    public void Start(){
        listener.ExclusiveAddressUse=true;
        listener.Start(4);
        new Thread(Serve){IsBackground=true}.Start();
    }
    public void Dispose(){closed=true;listener.Stop();}
    void Serve(){
        while(!closed) try {
            using(var c=listener.AcceptTcpClient()){
                c.ReceiveTimeout=c.SendTimeout=1800;
                using(var stream=c.GetStream()){
                    string reply=Read(stream);
                    byte[] bytes=Encoding.ASCII.GetBytes("HTTP/1.1 "+(reply==null?"400 Bad Request":"200 OK")+
                      "\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: "+
                      (reply??"").Length+"\r\n\r\n"+reply);
                    stream.Write(bytes,0,bytes.Length);
                }
            }
        } catch(Exception){if(!closed) Thread.Sleep(50);}
    }
    internal string Read(Stream stream){
        var header=new StringBuilder();
        byte[] end={13,10,13,10};
        int n=0;
        while(n<4){
            int ch=stream.ReadByte();
            if(ch<0 || ch>127 || header.Length>=8192) return null;
            header.Append((char)ch);
            n=ch==end[n]?n+1:0;
        }
        var lines=header.ToString().Split(new[]{"\r\n"},StringSplitOptions.RemoveEmptyEntries);
        if(lines.Length<3) return null;
        var fields=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        foreach(var line in lines.Skip(1)){
            int sep=line.IndexOf(':');
            if(sep<1) return null;
            string name=line.Substring(0,sep).Trim();
            if(fields.ContainsKey(name)) return null;
            fields.Add(name,line.Substring(sep+1).Trim());
        }
        string host,code,len;
        if(fields.ContainsKey("Origin") || fields.ContainsKey("Transfer-Encoding") ||
           !fields.TryGetValue("Host",out host) || host!="127.0.0.1:41827" ||
           !fields.TryGetValue("X-VoiceRadar",out code)) return null;
        if(lines[0]=="GET /pair HTTP/1.1" && code==Code.Substring(0,32)) return "VR1 "+Code.Substring(32)+(VoiceOnline && (VoiceProbe=="connected" || VoiceProbe=="disconnected")?" VOICE":"");
        if(lines[0]=="GET /capabilities HTTP/1.1" && code==Code)
            return received?capabilities:"waiting";
        if(lines[0]=="GET /health HTTP/1.1" && code==Code)
            return (received?"js-ok":"js-waiting")+" "+(VoiceOnline?"bridge-online "+VoiceProbe:"bridge-offline");
        int size;
        bool bridge=lines[0]=="POST /voice HTTP/1.1" || lines[0]=="POST /order HTTP/1.1";
        if((!bridge && (lines[0]!="POST /view HTTP/1.1" || code!=Code)) || !fields.TryGetValue("Content-Length",out len) ||
           !int.TryParse(len,out size) || size<5 || size>(bridge?160:4194304)) return null;
        byte[] body=new byte[size];
        for(int pos=0;pos<size;){
            int count=stream.Read(body,pos,size-pos);
            if(count<=0) return null;
            pos+=count;
        }
        if(bridge)return Voice(lines[0],code,Encoding.ASCII.GetString(body));
        var rows=new UTF8Encoding(false,true).GetString(body).Split('\n');
        int cue;
        if(rows.Length<2 || rows.Length>105 || !rows[0].StartsWith("VR1\t") ||
           !int.TryParse(rows[0].Substring(4),out cue) || !rows[1].StartsWith("S\t")) return null;
        bool pulse=rows.Last()=="W\t=";
        if(pulse && !received)return "FULL";
        bool web=pulse || rows.Last().StartsWith("W\t{");
        foreach(var line in rows.Skip(1).Take(rows.Length-(web?2:1))){
            var parts=line.Split('\t');
            if(parts.Length!=3 || parts[0].Length!=1 || !"SRCL".Contains(parts[0]) || line.Length>220) return null;
        }
        accept(rows);
        if(web && !pulse){
            // Whitelist the diagnostic prefix only. No account, channel or user fields.
            var prefix=rows.Last();
            var match=System.Text.RegularExpressions.Regex.Match(prefix.Substring(0,Math.Min(240,prefix.Length)),
                @"^W\t\{""rev"":\d+,""model"":\{""selfVoice"":(true|false),""nativeVoiceState"":(true|false),""subscriptionHook"":(true|false),""bulkSeen"":(\d+),""addedGuilds"":(\d+),");
            capabilities=match.Success?"controls="+match.Groups[1].Value+" state="+match.Groups[2].Value+
                " subscriptions="+match.Groups[3].Value+" frames="+match.Groups[4].Value+" requests="+match.Groups[5].Value:"unknown";
            received=true;
        }
        lock(this){
            string command=pending;pending=null;
            if(web && command!=null && DateTime.UtcNow.Ticks-queued<TimeSpan.TicksPerSecond*3)
                return "OK "+Uri.EscapeDataString(command);
        }
        if(web && Background && rows[1]=="S\tV2\tB")return "HIDDEN";
        return web && rows[1].StartsWith("S\tV2\t")?"OK2":"OK";
    }
}

sealed class RadarWindow : Form {
    readonly LocalView server;
    readonly System.Windows.Forms.Timer timer=new System.Windows.Forms.Timer();
    readonly string settings=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"VoiceRadarWindow","window.txt");
    readonly NotifyIcon tray=new NotifyIcon();
    string wav="";
    DateTime updated;
    int soundId;
    bool sound=true, hot, alt, waiting=true, userHidden, exiting;
    int volume=60, zoom=100;
    readonly System.Windows.Forms.Timer zoomTimer=new System.Windows.Forms.Timer {Interval=16};
    readonly System.Diagnostics.Stopwatch zoomClock=new System.Diagnostics.Stopwatch();
    double zoomFrom;
    void AdvanceZoom(object sender,EventArgs e){
        if(!ready || web.IsDisposed){zoomTimer.Stop();return;}
        double t=Math.Min(1.0,zoomClock.Elapsed.TotalMilliseconds/170.0);
        web.ZoomFactor=zoom/100.0+(zoomFrom-zoom/100.0)*Math.Pow(1-t,3);
        if(t>=1){zoomTimer.Stop();zoomClock.Stop();}
    }
    static readonly string[] themes={"glass","ivory","oled"};
    static readonly string[] fonts={"inter","exo","segoe","helvetica","unbounded","jetbrains"};
    string theme="glass", fontChoice="inter";
    string language="auto", extraKey="R";
    string autoLanguage=System.Globalization.CultureInfo.CurrentUICulture.TwoLetterISOLanguageName;
    ActivityCard activity;
    int activityBatch;
    sealed class ActivityCard:Form {
        readonly System.Windows.Forms.Timer clock=new System.Windows.Forms.Timer{Interval=40};
        readonly System.Diagnostics.Stopwatch age=new System.Diagnostics.Stopwatch();
        string heading,detail;
        Color accent,secondary;
        protected override bool ShowWithoutActivation {get{return true;}}
        protected override CreateParams CreateParams {get{var cp=base.CreateParams;cp.ExStyle|=0x08000080;return cp;}}
        public ActivityCard(Action open){
            FormBorderStyle=FormBorderStyle.None;ShowInTaskbar=false;TopMost=true;
            StartPosition=FormStartPosition.Manual;DoubleBuffered=true;Cursor=Cursors.Hand;
            ClientSize=new Size(342,92);
            using(var path=new System.Drawing.Drawing2D.GraphicsPath()){
                for(int i=0;i<4;i++)path.AddArc(i==0||i==3?0:Width-30,i<2?0:Height-30,30,30,180+i*90,90);
                path.CloseFigure();Region=new Region(path);
            }
            MouseClick+=(s,e)=>{Hide();clock.Stop();if(e.X<Width-38)open();};
            clock.Tick+=(s,e)=>{
                if(age.ElapsedMilliseconds>=7000){Hide();clock.Stop();}
                else Invalidate();
            };
        }
        public void Present(string title,string body,string theme){
            heading=title;detail=body;
            bool light=theme=="ivory";
            BackColor=ColorTranslator.FromHtml(light?"#FFF9EF":theme=="oled"?"#090909":"#1E263C");
            ForeColor=light?Color.FromArgb(42,36,32):Color.WhiteSmoke;
            secondary=light?Color.DimGray:Color.FromArgb(186,194,211);
            accent=light?Color.SlateBlue:Color.FromArgb(179,167,255);
            var area=Screen.PrimaryScreen.WorkingArea;
            Location=new Point(area.Right-Width-18,area.Bottom-Height-18);
            age.Restart();clock.Start();Invalidate();Show();
        }
        protected override void OnPaint(PaintEventArgs e){
            var g=e.Graphics;g.SmoothingMode=System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            var flags=TextFormatFlags.SingleLine|TextFormatFlags.EndEllipsis|TextFormatFlags.NoPrefix|TextFormatFlags.VerticalCenter;
            using(var bold=new Font("Segoe UI",10,FontStyle.Bold))
            using(var normal=new Font("Segoe UI",9))
            using(var pen=new Pen(accent,2)){
                g.DrawEllipse(pen,17,28,30,30);
                g.DrawLines(pen,new[]{new Point(21,43),new Point(27,43),new Point(30,36),new Point(34,50),new Point(38,43),new Point(43,43)});
                TextRenderer.DrawText(g,heading,bold,new Rectangle(59,15,243,25),ForeColor,flags);
                TextRenderer.DrawText(g,detail,normal,new Rectangle(59,41,265,24),secondary,flags);
                g.DrawLine(pen,317,18,325,26);g.DrawLine(pen,317,26,325,18);
                g.DrawLine(pen,19,80,19+304*Math.Max(0,1-age.ElapsedMilliseconds/7000f),80);
            }
        }
        protected override void Dispose(bool disposing){if(disposing)clock.Dispose();base.Dispose(disposing);}
    }
    static readonly string[] audioExt={".wav",".mp3",".ogg",".m4a"};
    // Keep previously selected files playable after the picker limit changed.
    bool LocalSound(string path,int maxBytes=10*1024*1024){
        try{
            return path.Length>3 && path[1]==':' && path[2]=='\\' &&
              audioExt.Contains(Path.GetExtension(path).ToLowerInvariant()) &&
              File.Exists(path) && new FileInfo(path).Length<=maxBytes;
        }catch{return false;}
    }
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h,int id,uint modifiers,uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h,int id);
    bool globalPrimary=false;
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint processId);
    bool PrimaryAllowed(){
        if(globalPrimary || Form.ActiveForm!=null)return true;
        try{
            uint pid;
            if(GetWindowThreadProcessId(GetForegroundWindow(),out pid)==0)return false;
            using(var process=System.Diagnostics.Process.GetProcessById((int)pid)){
                var name=process.ProcessName;
                return name=="Discord" || name=="DiscordDevelopment" || name=="DiscordCanary" || name=="DiscordPTB";
            }
        }catch{return false;}
    }
    string primary="Alt+2";
    int keyId=32;
    bool AssignKey(string spec){
        var parts=spec.Split('+');
        var key=parts.Last();
        if(key.Length!=1 || !"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ".Contains(key))return false;
        uint mods=spec=="Alt+"+key?1u:spec=="Ctrl+Shift+"+key?6u:spec=="Ctrl+Alt+"+key?3u:0u;
        if(mods==0)return false;
        if(primary==spec && alt)return true;
        int next=alt?(keyId==32?33:32):keyId;
        if(!RegisterHotKey(Handle,next,0x4000u|mods,key[0]))return false;
        if(alt)UnregisterHotKey(Handle,keyId);
        keyId=next;alt=true;primary=spec;
        tray.Text="VoiceRadar · "+primary;
        return true;
    }
    class Companion {
        public Form form;
        public WebView2 ui,site;
        public string kind,target;
        public bool ready;
    }
    readonly List<Companion> windows=new List<Companion>();
    string page;
    CoreWebView2Environment environment;
    string T(string ru,string en){return (language=="auto"?autoLanguage:language)=="ru"?ru:en;}
    void RefreshTrayLabels(){
        tray.ContextMenuStrip.Items[0].Text=T("Показать / скрыть","Show / hide");
        tray.ContextMenuStrip.Items[1].Text=T("Завершить VoiceRadar","Quit VoiceRadar");
    }
    void RefreshWindow(Companion c){
        if(!c.ready || c.form.IsDisposed || c.ui.IsDisposed)return;
        if(c.kind=="sensor")c.ui.Height=(int)(94*zoom/100.0);
        if(c.kind=="browser")c.ui.Height=(int)(143*zoom/100.0);
        if(c.kind=="joined")c.form.Text="VoiceRadar / "+T("Вошли в голосовой канал","Joined voice");
        else if(c.kind=="room")c.form.Text="VoiceRadar / "+T("Состав канала","Room members");
        else if(c.kind!="browser"&&c.kind!="sensor")c.form.Text="VoiceRadar   /   "+(c.kind=="mod"?T("Модерация","Mod View"):c.kind=="health"?T("Диагностика","Diagnostics"):c.kind=="alerts"?T("Уведомления","Alerts"):T("Профиль","Profile"));
        c.ui.ZoomFactor=zoom/100.0;
        c.ui.CoreWebView2.PostWebMessageAsJson(StateJson(c.kind));
    }
    async void OpenView(string kind,string address){
        if(kind!="joined" && kind!="profile" && kind!="mod" && kind!="room" && kind!="sensor" && kind!="health" && kind!="browser" && kind!="alerts")return;
        Uri uri=null;
        if((kind=="browser"||kind=="sensor") && (!Uri.TryCreate(address,UriKind.Absolute,out uri) || uri.Scheme!="https" || uri.UserInfo.Length!=0 || !uri.IsDefaultPort || uri.HostNameType!=UriHostNameType.Dns))return;
        var old=windows.FirstOrDefault(x=>x.kind==kind);
        if(old!=null){
            if(old.target==address){if(old.site!=null&&old.site.CoreWebView2!=null&&old.site.Source!=null&&old.site.Source.AbsoluteUri!=address)old.site.CoreWebView2.Navigate(address);old.form.Show();old.form.WindowState=FormWindowState.Normal;old.form.Activate();RefreshWindow(old);return;}
            old.form.Close();
        }
        var c=new Companion{kind=kind,target=address,form=new Form{Icon=this.Icon},ui=new WebView2()};
        var f=c.form;
        f.Text="VoiceRadar   /   "+(kind=="mod"?T("Модерация","Mod View"):kind=="health"?T("Диагностика","Diagnostics"):kind=="alerts"?T("Уведомления","Alerts"):kind=="joined"?T("Вошли в голосовой канал","Joined voice"):kind=="profile"?T("Профиль","Profile"):kind=="room"?T("Состав канала","Room members"):uri.Host);
        f.Size=new Size(kind=="browser"?1090:790,720);f.MinimumSize=new Size(500,400);
        f.StartPosition=FormStartPosition.CenterParent;f.BackColor=BackColor;
        Rectangle saved;
        if(windowPlaces.TryGetValue(kind,out saved)){
            f.StartPosition=FormStartPosition.Manual;
            f.Bounds=FitBounds(saved,f.MinimumSize);
        }
        c.ui.DefaultBackgroundColor=BackColor;c.ui.Dock=DockStyle.Fill;
        if(kind=="browser"||kind=="sensor"){
            c.ui.Dock=DockStyle.Top;c.ui.Height=(int)(155*zoom/100.0);
            c.site=new WebView2{Dock=DockStyle.Fill,DefaultBackgroundColor=BackColor};
            f.Controls.Add(c.site);
        }
        f.Controls.Add(c.ui);windows.Add(c);UpdateBackground();
        f.FormClosed+=(s,e)=>{
            windowPlaces[kind]=f.WindowState==FormWindowState.Normal?f.Bounds:f.RestoreBounds;
            windows.Remove(c);UpdateBackground();SavePrefs();
        };
        f.Show(this);
        try{
            await c.ui.EnsureCoreWebView2Async(environment);
            if(f.IsDisposed)return;
            var core=c.ui.CoreWebView2;
            core.Settings.AreDevToolsEnabled=false;
            core.Settings.AreHostObjectsAllowed=false;
            core.Settings.AreDefaultContextMenusEnabled=false;
            core.NavigationStarting+=(s,e)=>{if(c.ready)e.Cancel=true;};
            core.NewWindowRequested+=(s,e)=>e.Handled=true;
            core.PermissionRequested+=(s,e)=>e.State=CoreWebView2PermissionState.Deny;
            core.WebMessageReceived+=(s,e)=>{
                var m=e.TryGetWebMessageAsString();
                if(m=="ready"){c.ready=true;RefreshWindow(c);return;}
                if(m=="close"){f.Close();return;}
                if(m=="show"){Reveal();return;}
                if(m.StartsWith("sensor:",StringComparison.Ordinal)){OpenSensor(m.Substring(7));return;}
                if(m=="back" && c.site!=null && c.site.CanGoBack)c.site.GoBack();
                if(m=="forward" && c.site!=null && c.site.CanGoForward)c.site.GoForward();
                if(m=="reload" && c.site!=null && c.site.CoreWebView2!=null)c.site.Reload();
                if(m.StartsWith("site:"))OpenView("browser",m.Substring(5));
                if(m.StartsWith("{")&&!waiting)server.Queue(m);
            };
            core.NavigateToString(page.Replace("<script>","<script>window.viewKind='"+kind+"';"));
            if(c.site==null)return;
            var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(Path.GetDirectoryName(settings),"Sites"));
            if(f.IsDisposed)return;
            await c.site.EnsureCoreWebView2Async(env);
            if(f.IsDisposed)return;
            var site=c.site.CoreWebView2;
            site.Settings.AreHostObjectsAllowed=false;
            site.PermissionRequested+=(s,e)=>e.State=CoreWebView2PermissionState.Deny;
            site.DownloadStarting+=(s,e)=>e.Cancel=true;
            site.NavigationStarting+=(s,e)=>{
                Uri next;
                if(!Uri.TryCreate(e.Uri,UriKind.Absolute,out next)||next.Scheme!="https"||next.UserInfo.Length>0){e.Cancel=true;return;}
                f.Text="VoiceRadar   /   "+next.GetLeftPart(UriPartial.Authority);
            };
            site.NewWindowRequested+=(s,e)=>{
                e.Handled=true;
                Uri next;if(e.IsUserInitiated&&Uri.TryCreate(e.Uri,UriKind.Absolute,out next)&&next.Scheme=="https")site.Navigate(next.AbsoluteUri);
            };
            if(kind=="sensor"){site.Settings.IsWebMessageEnabled=false;site.Navigate(uri.AbsoluteUri);return;}
            bool asking=false;
            site.WebMessageReceived+=(s,e)=>{
                string m;
                try{m=e.TryGetWebMessageAsString();}catch{return;}
                if(asking || waiting || !c.ready || f.IsDisposed || e.Source!=uri.AbsoluteUri || site.Source!=uri.AbsoluteUri)return;
                string[] available={"profile","history","pin","bell","channel","follow","magnet","mute","deafen","disconnect"};
                if(!m.StartsWith("VoiceRadar:") || !available.Contains(m.Substring(11)))return;
                asking=true;
                try{
                    if(MessageBox.Show(f,uri.AbsoluteUri+"\n\n"+T("Запрос сайта","Website request")+" · "+m.Substring(11)+"\n"+T("Передать действие в VoiceRadar?","Send this action to VoiceRadar?"),"VoiceRadar",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)==DialogResult.Yes
                       && !f.IsDisposed && site.Source==uri.AbsoluteUri && !waiting)core.PostWebMessageAsString("command:"+m.Substring(11));
                }finally{asking=false;}
            };
            site.Navigate(uri.AbsoluteUri);
        }catch(Exception ex){if(!f.IsDisposed){MessageBox.Show(f,ex.Message,"VoiceRadar");f.Close();}}
    }
    string StateJson(string kind){
        var flags="{\"windowVersion\":\""+Release.Version+"\","+("\"globalPrimary\":"+globalPrimary+",\"top\":"+TopMost+",\"hot\":"+hot+",\"alt\":"+alt+",\"sound\":"+sound+",\"custom\":"+(wav!="")).ToLowerInvariant();
        return flags+",\"theme\":\""+theme+"\",\"font\":\""+fontChoice+"\""+",\"voiceProbe\":\""+server.VoiceProbe+"\",\"voiceOnline\":"+(server.VoiceOnline?"true":"false")+",\"primary\":\""+primary+"\",\"lang\":\""+language+"\",\"extra\":\""+extraKey+"\",\"volume\":"+volume+",\"zoom\":"+zoom+",\"data\":"+(latest??"null")+"}";
    }
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hwnd,int message,IntPtr wp,IntPtr lp);
    Rectangle listBounds=Rectangle.Empty;
    readonly Dictionary<string,Rectangle> windowPlaces=new Dictionary<string,Rectangle>();
    static Rectangle FitBounds(Rectangle saved,Size minimum){
        var area=Screen.FromRectangle(saved).WorkingArea;
        int width=Math.Min(area.Width,Math.Max(minimum.Width,saved.Width));
        int height=Math.Min(area.Height,Math.Max(minimum.Height,saved.Height));
        return new Rectangle(Math.Max(area.Left,Math.Min(saved.X,area.Right-width)),
            Math.Max(area.Top,Math.Min(saved.Y,area.Bottom-height)),width,height);
    }
    void HistorySize(bool compact){
        if(compact && listBounds.IsEmpty && WindowState==FormWindowState.Normal){
            listBounds=Bounds;
            int w=Math.Min(Width,822*zoom/100),h=Math.Min(Height,522*zoom/100);
            Rectangle saved;
            Bounds=FitBounds(windowPlaces.TryGetValue("history",out saved)?saved:
                new Rectangle(Left+(Width-w)/2,Top+(Height-h)/2,w,h),MinimumSize);
        }else if(!compact && !listBounds.IsEmpty){
            windowPlaces["history"]=WindowState==FormWindowState.Normal?Bounds:RestoreBounds;
            Bounds=listBounds;listBounds=Rectangle.Empty;
        }
    }
    void RoundFrame(){
        if(Width<40||Height<40)return;
        using(var path=new System.Drawing.Drawing2D.GraphicsPath()){
            int d=WindowState==FormWindowState.Normal&&Width>900?32:24;
            path.AddArc(0,0,d,d,180,90);path.AddArc(Width-d,0,d,d,270,90);
            path.AddArc(Width-d,Height-d,d,d,0,90);path.AddArc(0,Height-d,d,d,90,90);
            path.CloseFigure();Region=new Region(path);
        }
    }
    void UpdateBackground(){
        if(server!=null)server.Background=windows.Count==0 && (!Visible || WindowState==FormWindowState.Minimized);
    }
    internal static string SensorUrl(string id){
        ulong value;
        if(String.IsNullOrEmpty(id)||id.Length<16||id.Length>20||id[0]=='0'||
           id.Any(c=>c<'0'||c>'9')||!UInt64.TryParse(id,out value))return null;
        return "https://discord-sensor.com/"+id;
    }
    void OpenSensor(string id){
        string url=SensorUrl(id);
        if(url==null||waiting)return;
        OpenView("sensor",url);
    }
    void Reveal(){
        if(activity!=null)activity.Hide();
        userHidden=false;
        if(!Visible)Show();
        if(WindowState==FormWindowState.Minimized)WindowState=FormWindowState.Normal;
        Activate();
        if(ready)web.Focus();
    }
    void Conceal(){userHidden=true;server.Clear();Hide();}
    void ToggleRadar(){
        if(Visible && WindowState!=FormWindowState.Minimized)Conceal();
        else Reveal();
    }
    protected override void WndProc(ref Message msg){
        if(msg.Msg==0x0312 && ((msg.WParam.ToInt32()==keyId && alt && PrimaryAllowed())||(msg.WParam.ToInt32()==31 && hot))){
            ToggleRadar();return;
        }
        base.WndProc(ref msg);
    }
    void RegisterAlt(){
        if(!PrimaryAllowed()){
            if(alt){UnregisterHotKey(Handle,keyId);alt=false;SendWeb();}
            return;
        }
        if(alt)return;
        alt=AssignKey(primary);
        if(alt)SendWeb();
    }
    void SetExtraKey(bool enable){
        if(hot)UnregisterHotKey(Handle,31);
        hot=enable && RegisterHotKey(Handle,31,0x4003,(uint)extraKey[0]);
    }
    WebView2 web;
    string latest;
    bool ready;
    async void InitWeb(){
        try{
            web=new WebView2{Dock=DockStyle.Fill,DefaultBackgroundColor=Color.FromArgb(9,9,14)};
            Controls.Add(web);web.BringToFront();
            var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(Path.GetDirectoryName(settings),"WebData"));
            environment=env;await web.EnsureCoreWebView2Async(env);
            var core=web.CoreWebView2;
            web.ZoomFactor=zoom/100.0;
            core.Settings.IsZoomControlEnabled=false;
            core.Settings.AreDefaultContextMenusEnabled=false;
            core.Settings.AreDevToolsEnabled=false;
            core.Settings.AreHostObjectsAllowed=false;
            core.NewWindowRequested+=(s,e)=>e.Handled=true;
            core.NavigationStarting+=(s,e)=>{if(ready)e.Cancel=true;};
            core.PermissionRequested+=(s,e)=>e.State=CoreWebView2PermissionState.Deny;
            core.WebMessageReceived+=(s,e)=>{
                string msg=e.TryGetWebMessageAsString();
                if(msg=="ready"){ready=true;SendWeb();return;}
                if(msg.StartsWith("sensor:",StringComparison.Ordinal)){OpenSensor(msg.Substring(7));return;}
                if(msg=="health")server.Probe();
                if(msg=="joined" || msg=="room" || msg=="health" || msg=="mod" || msg=="profile" || msg=="alerts"){OpenView(msg,"");return;}
                if(msg=="historySize" || msg=="listSize"){HistorySize(msg=="historySize");return;}
                if(msg=="drag" || msg=="resize"){
                    ReleaseCapture();
                    SendMessage(Handle,0xA1,new IntPtr(msg=="drag"?2:17),IntPtr.Zero);
                    return;
                }
                if(msg=="resetViews"){foreach(var child in windows.ToArray())child.form.Close();return;}
                if(msg.StartsWith("site:")){OpenView("browser",msg.Substring(5));return;}
                if(msg.StartsWith("primary:")){
                    if(!AssignKey(msg.Substring(8)))MessageBox.Show(T("Сочетание занято. Прежняя клавиша сохранена.","Shortcut in use. Previous shortcut kept."));
                    SavePrefs();SendWeb();return;
                }
                if(msg.StartsWith("activity:")){
                    if(!Visible||WindowState==FormWindowState.Minimized){
                        var fields=msg.Substring(9).Split('\n');
                        if(fields.Length==3 && int.TryParse(fields[0],out activityBatch)){
                            if(activity==null)activity=new ActivityCard(()=>{
                                Reveal();
                                if(activityBatch>0 && ready)web.CoreWebView2.PostWebMessageAsString("joined:"+activityBatch);
                            });
                            activity.Present(fields[1],fields[2],theme);
                        }
                    }
                    return;
                }
                if(msg=="show"){Reveal();return;}
                if(msg=="toggle"){ToggleRadar();return;}
                if(msg=="hide"){Conceal();return;}
                if(msg.StartsWith("theme:") && themes.Contains(msg.Substring(6))){
                    if(theme==msg.Substring(6))return;
                    theme=msg.Substring(6);SavePrefs();SendWeb();return;
                }
                if(msg.StartsWith("font:") && fonts.Contains(msg.Substring(5))){
                    if(fontChoice==msg.Substring(5))return;
                    fontChoice=msg.Substring(5);SavePrefs();SendWeb();return;
                }
                if(msg=="globalPrimary"){globalPrimary=!globalPrimary;RegisterAlt();SavePrefs();SendWeb();return;}
                if(msg=="top"){TopMost=!TopMost;SavePrefs();SendWeb();return;}
                if(msg=="sound"){sound=!sound;SavePrefs();SendWeb();return;}
                if(msg=="test"){Play();return;}
                if(msg.Length==6 && msg.StartsWith("tone:") && msg[5]>='1' && msg[5]<='5'){
                    Play(msg[5]-'0',true);return;
                }
                if(msg=="wav"){ChooseSound();return;}
                if(msg=="reset"){wav="";SavePrefs();SendWeb();Play();return;}
                if(msg=="audio-error")return;
                if(msg=="center"){CenterToScreen();SavePrefs();return;}
                if(msg=="locale:ru" || msg=="locale:en"){autoLanguage=msg.Substring(7);RefreshTrayLabels();return;}
                if(msg=="ru" || msg=="en" || msg=="auto"){language=msg;RefreshTrayLabels();SavePrefs();SendWeb();return;}
                if(msg.StartsWith("extra:") && msg.Length==7 && "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".Contains(msg[6])){
                    extraKey=msg.Substring(6);SetExtraKey(hot);SavePrefs();SendWeb();return;
                }
                int value;
                if(msg.StartsWith("volume:") && Int32.TryParse(msg.Substring(7),out value) && value>=0 && value<=100){
                    volume=value;SavePrefs();SendWeb();return;
                }
                if(msg.StartsWith("zoom-preview:") && Int32.TryParse(msg.Substring(13),out value) && value>=100 && value<=150){
                    zoomTimer.Stop();web.ZoomFactor=value/100.0;return;
                }
                if(msg.StartsWith("zoom:") && Int32.TryParse(msg.Substring(5),out value) && value>=100 && value<=150){
                    if(zoom==value){web.ZoomFactor=zoom/100.0;return;}
                    zoomFrom=web.ZoomFactor;zoom=value;
                    if(SystemInformation.IsMenuAnimationEnabled){zoomClock.Restart();zoomTimer.Start();}
                    else{zoomTimer.Stop();web.ZoomFactor=zoom/100.0;}
                    SavePrefs();SendWeb();return;
                }
                if(msg=="hot"){SetExtraKey(!hot);SavePrefs();SendWeb();return;}
                if(msg=="min"){WindowState=FormWindowState.Minimized;return;}
                if(msg.StartsWith("{") && !waiting)server.Queue(msg);
            };
            using(var stream=typeof(RadarWindow).Assembly.GetManifestResourceStream("Radar.html"))
            using(var reader=new StreamReader(stream)) {page=reader.ReadToEnd();
                using(var svg=new StreamReader(typeof(RadarWindow).Assembly.GetManifestResourceStream("VoiceRadar.svg")))
                    page=page.Replace("<!--radar-symbol-->",svg.ReadToEnd());
                core.NavigateToString(page);}
        }catch(Exception ex){MessageBox.Show("WebView2: "+ex.Message);exiting=true;Close();}
    }
    void SendWeb(){
        if(!ready || web.IsDisposed)return;
        web.CoreWebView2.PostWebMessageAsJson(StateJson("main"));
        foreach(var c in windows.ToArray()){
            if(latest==null)c.form.Close();
            else RefreshWindow(c);
        }
    }
    void ChooseSound(){
        using(var d=new OpenFileDialog{Filter=T("Аудио","Audio")+"|*.wav;*.mp3;*.ogg;*.m4a",CheckFileExists=true}){
            if(d.ShowDialog(this)!=DialogResult.OK)return;
            if(!LocalSound(d.FileName,2*1024*1024)){MessageBox.Show(T("Выберите локальный аудиофайл до 2 МБ.","Choose a local audio file up to 2 MB."));return;}
            wav=d.FileName;SavePrefs();SendWeb();Play();
        }
    }
    public RadarWindow(){
        Text="VoiceRadar "+Release.Version;BackColor=Color.FromArgb(9,9,14);
        FormBorderStyle=FormBorderStyle.None;MinimumSize=new Size(500,420);StartPosition=FormStartPosition.CenterScreen;
        Size=new Size(Math.Min(1082,Screen.PrimaryScreen.WorkingArea.Width),Math.Min(842,Screen.PrimaryScreen.WorkingArea.Height));
        TopMost=true;
        server=new LocalView(rows=>{
            if(IsDisposed || Disposing || !IsHandleCreated)return;
            try{BeginInvoke((Action)(()=>{if(!IsDisposed && !Disposing)Receive(rows);}));}
            catch(InvalidOperationException){/* Window closed during dispatch. */}
        });
        VisibleChanged+=(s,e)=>UpdateBackground();
        Resize+=(s,e)=>{UpdateBackground();RoundFrame();};RoundFrame();
        LoadPrefs();
        Icon=System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        tray.Icon=Icon;tray.Text="VoiceRadar · "+primary;
        var menu=new ContextMenuStrip();
        menu.Items.Add(T("Показать / скрыть","Show / hide"),null,(s,e)=>ToggleRadar());
        menu.Items.Add(T("Завершить VoiceRadar","Quit VoiceRadar"),null,(s,e)=>{exiting=true;Close();});
        tray.ContextMenuStrip=menu;tray.DoubleClick+=(s,e)=>Reveal();
        zoomTimer.Tick+=AdvanceZoom;
        timer.Interval=1000;
        string oldProbe="";bool oldVoice=false;
        timer.Tick+=(s,e)=>{
            bool online=server.VoiceOnline;
            if(online!=oldVoice || oldProbe!=server.VoiceProbe){oldProbe=server.VoiceProbe;oldVoice=online;SendWeb();}
            RegisterAlt();
            if(!waiting && (DateTime.UtcNow-updated).TotalSeconds>13){
                waiting=true;latest=null;server.Expire();SendWeb();Hide();soundId=0;
            }
        };
        Shown+=(s,e)=>{
            Hide();
            try{server.Start();}catch{MessageBox.Show(T("Порт 41827 занят.","Port 41827 is already in use."));exiting=true;Close();return;}
            tray.Visible=true;RegisterAlt();
            SetExtraKey(hot);timer.Start();InitWeb();
        };
        FormClosing+=(s,e)=>{
            if(!exiting && e.CloseReason==CloseReason.UserClosing){e.Cancel=true;SavePrefs();Conceal();}
        };
        FormClosed+=(s,e)=>{
            if(alt)UnregisterHotKey(Handle,keyId);
            if(hot)UnregisterHotKey(Handle,31);
            if(activity!=null)activity.Dispose();timer.Stop();timer.Dispose();zoomTimer.Dispose();tray.Dispose();server.Dispose();SavePrefs();
        };
    }
    static readonly string[] tones={"","join","leave","stream","move","alert"};
    void Play(int kind=0,bool preview=false){
        if(!ready || volume==0 || web.IsDisposed)return;
        try{
            byte[] data;
            string mime="wav";
            string tone=kind>0 && kind<tones.Length ? Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"Sounds",tones[kind]+".wav") : "";
            if(!preview && LocalSound(wav)){
                string ext=Path.GetExtension(wav).ToLowerInvariant();
                mime=ext==".mp3"?"mpeg":ext==".m4a"?"mp4":ext.Substring(1);
                data=File.ReadAllBytes(wav);
            }else if(File.Exists(tone) && new FileInfo(tone).Length<=512000){
                data=File.ReadAllBytes(tone);
            }else{
                using(var stream=typeof(RadarWindow).Assembly.GetManifestResourceStream("Chime.wav"))
                using(var buffer=new MemoryStream()){stream.CopyTo(buffer);data=buffer.ToArray();}
            }
            web.CoreWebView2.PostWebMessageAsString("data:audio/"+mime+";base64,"+Convert.ToBase64String(data));
        }catch(IOException){}catch(InvalidOperationException){}
    }
    bool buildReported;
    void Receive(string[] rows){
        updated=DateTime.UtcNow;
        bool first=waiting;
        waiting=false;
        if(rows.Last()=="W\t=")return;
        var json=rows.Last().StartsWith("W\t")?rows.Last().Substring(2):null;
        if(!buildReported && json!=null){
            try{
                var active=json.Contains("\"radarVersion\":\""+Release.Version+"\"");
                File.WriteAllText(Path.Combine(Path.GetDirectoryName(settings),"runtime-version.txt"),active?Release.Version:"legacy");
                buildReported=active;
            }catch(IOException){}catch(UnauthorizedAccessException){}
        }
        if(json!=latest || first){latest=json;SendWeb();}
        if(first && !userHidden)Show();
        int next=int.Parse(rows[0].Substring(4));
        if(next!=soundId && !first){
            if(sound)Play(next%10);

        }
        soundId=next;
    }
    void LoadPrefs(){
        try{
            var v=File.ReadAllLines(settings);
            if(v.Length<6)return;
            var rect=new Rectangle(int.Parse(v[0]),int.Parse(v[1]),int.Parse(v[2]),int.Parse(v[3]));
            if((rect.Width==1140 && rect.Height==780)||(rect.Width==850 && rect.Height==661)){
                var work=Screen.FromRectangle(rect).WorkingArea;
                int width=Math.Min(1082,work.Width),height=Math.Min(842,work.Height);
                int x=Math.Max(work.Left,Math.Min(work.Right-width,rect.X+(rect.Width-width)/2));
                int y=Math.Max(work.Top,Math.Min(work.Bottom-height,rect.Y+(rect.Height-height)/2));
                rect=new Rectangle(x,y,width,height);
            }
            if(Screen.AllScreens.Any(s=>s.WorkingArea.Contains(rect))){StartPosition=FormStartPosition.Manual;Bounds=rect;}
            TopMost=v[4]=="1";sound=v[5]=="1";
            if(v.Length>7)hot=v[7]=="1";
            if(v.Length>6 && LocalSound(v[6]))wav=v[6];
            int n;
            if(v.Length>8 && int.TryParse(v[8],out n) && n>=0 && n<=100)volume=n;
            if(v.Length>9 && int.TryParse(v[9],out n) && n>=100 && n<=150)zoom=n;
            if(v.Length>10 && (v[10]=="ru"||v[10]=="en"||v[10]=="auto"))language=v[10];
            if(v.Length>11 && v[11].Length==1 && "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".Contains(v[11]))extraKey=v[11];
            if(v.Length>15 && themes.Contains(v[15]))theme=v[15];
            if(v.Length>16 && fonts.Contains(v[16]))fontChoice=v[16];
            foreach(var line in v.Skip(17)){
                var parts=line.Split(' ');
                int x,y,w,h;
                if(parts.Length==5 && int.TryParse(parts[1],out x) && int.TryParse(parts[2],out y) &&
                   int.TryParse(parts[3],out w) && int.TryParse(parts[4],out h) && w>0 && h>0)
                    windowPlaces[parts[0]]=new Rectangle(x,y,w,h);
            }
            if(v.Length>14)globalPrimary=v[14]!="0";
            if(v.Length>13 && System.Text.RegularExpressions.Regex.IsMatch(v[13],@"^(Alt|Ctrl\+Shift|Ctrl\+Alt)\+[A-Z0-9]$"))primary=v[13];
        }catch{}
    }
    void SavePrefs(){
        try{
            var r=!listBounds.IsEmpty?listBounds:WindowState==FormWindowState.Normal?Bounds:RestoreBounds;
            Directory.CreateDirectory(Path.GetDirectoryName(settings));
            // Avoid truncating the last valid configuration on a failed write.
            var values=new[]{r.X.ToString(),r.Y.ToString(),r.Width.ToString(),r.Height.ToString(),TopMost?"1":"0",sound?"1":"0",wav,hot?"1":"0",volume.ToString(),zoom.ToString(),language,extraKey,"0",primary,globalPrimary?"1":"0",theme,fontChoice};
            string temp=settings+"."+Guid.NewGuid().ToString("N")+".tmp";
            try{
                if(!listBounds.IsEmpty)windowPlaces["history"]=WindowState==FormWindowState.Normal?Bounds:RestoreBounds;
                File.WriteAllLines(temp,values.Concat(windowPlaces.Select(pair=>String.Format("{0} {1} {2} {3} {4}",
                    pair.Key,pair.Value.X,pair.Value.Y,pair.Value.Width,pair.Value.Height))));
                if(File.Exists(settings))File.Replace(temp,settings,null);
                else File.Move(temp,settings);
            }finally{if(File.Exists(temp))File.Delete(temp);}
        }catch{}
    }
    protected override bool ShowWithoutActivation {get{return true;}}
    [STAThread] static void Main(){
        bool first;
        using(var mutex=new Mutex(true,"Local\\VoiceRadarAutoWindow",out first)){
            if(!first)return;
            Application.EnableVisualStyles();
            try{Application.Run(new RadarWindow());}
            catch(IOException){MessageBox.Show("Запустите Install.ps1 для настройки VoiceRadar.");}
        }
    }
}
