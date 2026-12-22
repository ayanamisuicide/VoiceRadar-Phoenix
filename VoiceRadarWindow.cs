// SPDX-License-Identifier: GPL-3.0-or-later
using System;
using System.IO;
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

sealed class LocalView : IDisposable {
    readonly TcpListener listener=new TcpListener(IPAddress.Loopback,41827);
    readonly Action<string[]> accept;
    public readonly string Code;
    volatile bool closed;
    public LocalView(Action<string[]> accept) {
        this.accept=accept;
        byte[] bytes=new byte[6];
        using(var rng=RandomNumberGenerator.Create()) rng.GetBytes(bytes);
        Code=BitConverter.ToString(bytes).Replace("-","");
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
        if(lines[0]=="GET /pair HTTP/1.1" && code==Code.Substring(0,6)) return "VR1 "+Code.Substring(6);
        int size;
        if(lines[0]!="POST /view HTTP/1.1" || code!=Code || !fields.TryGetValue("Content-Length",out len) ||
           !int.TryParse(len,out size) || size<5 || size>90000) return null;
        byte[] body=new byte[size];
        for(int pos=0;pos<size;){
            int count=stream.Read(body,pos,size-pos);
            if(count<=0) return null;
            pos+=count;
        }
        var rows=new UTF8Encoding(false,true).GetString(body).Split('\n');
        int cue;
        if(rows.Length<2 || rows.Length>105 || !rows[0].StartsWith("VR1\t") ||
           !int.TryParse(rows[0].Substring(4),out cue) || !rows[1].StartsWith("S\t")) return null;
        foreach(var line in rows.Skip(1)){
            var parts=line.Split('\t');
            if(parts.Length!=3 || parts[0].Length!=1 || !"SRCL".Contains(parts[0]) || line.Length>220) return null;
        }
        accept(rows);
        return "OK";
    }
}

sealed class RadarWindow : Form {
    readonly Color bg=Color.FromArgb(23,25,34), card=Color.FromArgb(37,40,53), mint=Color.FromArgb(103,231,189);
    readonly Label status=new Label(), sub=new Label();
    readonly TextBox filter=new TextBox();
    readonly ListBox list=new ListBox();
    readonly LocalView server;
    readonly System.Windows.Forms.Timer timer=new System.Windows.Forms.Timer();
    readonly List<Button> tabs=new List<Button>();
    readonly string settings=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"VoiceRadarWindow","window.txt");
    string selected="R", previous="", wav="";
    string[] data;
    DateTime updated;
    int soundId;
    CheckBox sound,top,hot;
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h,int id,uint modifiers,uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h,int id);
    bool registered;
    protected override void WndProc(ref Message msg){
        if(msg.Msg==0x0312 && msg.WParam.ToInt32()==31 && registered){
            if(Visible && WindowState!=FormWindowState.Minimized) Hide();
            else{Show();WindowState=FormWindowState.Normal;Activate();}
            return;
        }
        base.WndProc(ref msg);
    }
    Button pair;
    SoundPlayer player;
    static Font Face(float points,bool bold=false){return new Font("Segoe UI",points,bold?FontStyle.Bold:FontStyle.Regular);}
    Button Btn(Control parent,string title,int x,int y,int w,Action fn){
        var b=new Button{Text=title,Bounds=new Rectangle(x,y,w,32),BackColor=card,ForeColor=Color.White,FlatStyle=FlatStyle.Flat,UseMnemonic=false};
        b.FlatAppearance.BorderSize=0;b.Click+=(s,e)=>fn();parent.Controls.Add(b);return b;
    }
    CheckBox Check(string title,int x,int y,int w){
        var box=new CheckBox{Text=title,Checked=true,Bounds=new Rectangle(x,y,w,28)};Controls.Add(box);return box;
    }
    public RadarWindow(){
        Text="VoiceRadar  •  Windows";Font=Face(9.5f);BackColor=bg;ForeColor=Color.White;
        MinimumSize=new Size(462,400);ClientSize=new Size(510,610);StartPosition=FormStartPosition.CenterScreen;
        server=new LocalView(rows=>BeginInvoke((Action)(()=>Receive(rows))));
        status.SetBounds(16,13,ClientSize.Width-174,28);status.Font=Face(13,true);status.ForeColor=mint;
        sub.SetBounds(17,43,ClientSize.Width-34,24);sub.ForeColor=Color.LightSteelBlue;
        foreach(var l in new[]{status,sub}){l.AutoEllipsis=true;l.UseMnemonic=false;l.Anchor=AnchorStyles.Top|AnchorStyles.Left|AnchorStyles.Right;Controls.Add(l);}
        pair=Btn(this,"Копировать код",ClientSize.Width-155,14,140,()=>{
            try{Clipboard.SetText(server.Code);sub.Text="Код скопирован. Вставьте его в «Сервисе» VoiceRadar.";}catch{ShowCode();}
        });
        pair.Anchor=AnchorStyles.Right|AnchorStyles.Top;
        string[] titles={"Радар","Со мной","Лента"};
        for(int i=0;i<3;i++){string key="RCL".Substring(i,1);tabs.Add(Btn(this,titles[i],16+i*103,74,98,()=>{selected=key;Render();}));}
        top=Check("Поверх окон",329,76,115);top.CheckedChanged+=(s,e)=>TopMost=top.Checked;TopMost=true;
        var hint=new Label{Text="Поиск",Bounds=new Rectangle(17,121,58,24),ForeColor=Color.LightSteelBlue}; Controls.Add(hint);
        filter.SetBounds(76,118,ClientSize.Width-92,26);filter.BackColor=card;filter.ForeColor=Color.White;filter.BorderStyle=BorderStyle.FixedSingle;
        filter.Anchor=AnchorStyles.Left|AnchorStyles.Right|AnchorStyles.Top;filter.TextChanged+=(s,e)=>Render();Controls.Add(filter);
        list.SetBounds(16,155,ClientSize.Width-32,ClientSize.Height-254);
        list.BackColor=bg;list.ForeColor=Color.White;list.BorderStyle=BorderStyle.None;list.DrawMode=DrawMode.OwnerDrawFixed;list.ItemHeight=56;list.IntegralHeight=false;
        list.Anchor=AnchorStyles.Left|AnchorStyles.Top|AnchorStyles.Bottom|AnchorStyles.Right;
        list.DrawItem+=DrawRow;Controls.Add(list);
        int y=ClientSize.Height-49;
        sound=Check("Звук",16,y+2,78);
        var file=Btn(this,"Выбрать WAV",96,y,130,()=>{
            using(var d=new OpenFileDialog{Filter="Звук WAV|*.wav",CheckFileExists=true}){
                if(d.ShowDialog()!=DialogResult.OK)return;
                if(d.FileName.StartsWith(@"\\") || new FileInfo(d.FileName).Length>10485760){sub.Text="Выберите локальный WAV до 10 МБ";return;}
                wav=d.FileName;Play();
            }
        });
        var test=Btn(this,"Проверить",231,y,105,Play);
        var reset=Btn(this,"Сброс",341,y,85,()=>{wav="";Play();});
        foreach(Control c in new Control[]{sound,file,test,reset}) c.Anchor=AnchorStyles.Bottom|AnchorStyles.Left;
        hot=Check("Ctrl + Alt + R    ·    показать или скрыть окно",16,y-34,414);
        hot.Anchor=AnchorStyles.Bottom|AnchorStyles.Left;
        hot.Checked=false;
        hot.CheckedChanged+=(s,e)=>{
            if(registered){UnregisterHotKey(Handle,31);registered=false;}
            if(!hot.Checked)return;
            try{registered=RegisterHotKey(Handle,31,0x4003,0x52);}catch{}
            if(!registered){hot.Checked=false;MessageBox.Show("Не удалось назначить сочетание Ctrl + Alt + R.");}
        };
        LoadPrefs();ShowCode();Render();
        timer.Interval=1000;timer.Tick+=(s,e)=>{if(data!=null && (DateTime.UtcNow-updated).TotalSeconds>13){data=null;previous="";ShowCode();Render();}};
        Shown+=(s,e)=>{
            try{server.Start();timer.Start();}catch{MessageBox.Show("Локальный порт 41827 занят. Закройте вторую копию окна.");Close();}
        };
        FormClosed+=(s,e)=>{if(registered)UnregisterHotKey(Handle,31);timer.Stop();server.Dispose();if(player!=null)player.Dispose();SavePrefs();};
    }
    void ShowCode(){
        pair.Visible=true;status.Text="Код   "+server.Code;sub.Text="VoiceRadar  /  Сервис  /  Подключить окно";soundId=0;
    }
    void Play(){
        try{
            if(player!=null)player.Dispose();
            player=String.IsNullOrEmpty(wav)
                ? new SoundPlayer(typeof(RadarWindow).Assembly.GetManifestResourceStream("Chime.wav"))
                : new SoundPlayer(wav);
            player.Load();player.Play();
        }catch{wav="";sub.Text="Ошибка WAV. Выберите локальный PCM WAV.";}
    }
    void Receive(string[] rows){
        updated=DateTime.UtcNow;
        string key=String.Join("\n",rows);
        if(previous==key) return;
        previous=key;data=rows;pair.Visible=false;
        var head=rows[1].Split('\t');status.Text=head[1];sub.Text="Подключено   ·   "+head[2]+"   ·   "+DateTime.Now.ToString("HH:mm:ss");
        int next=int.Parse(rows[0].Substring(4));
        if(next!=soundId && sound.Checked)Play();
        soundId=next;Render();
    }
    void Render(){
        for(int i=0;i<3;i++){bool on=selected=="RCL".Substring(i,1);tabs[i].BackColor=on?mint:card;tabs[i].ForeColor=on?bg:Color.White;}
        int old=list.TopIndex;list.BeginUpdate();list.Items.Clear();
        if(data!=null) foreach(var line in data.Skip(2))
            if(line.StartsWith(selected+"\t") && line.Substring(2).IndexOf(filter.Text,StringComparison.OrdinalIgnoreCase)>=0) list.Items.Add(line);
        if(list.Items.Count==0)list.Items.Add(data==null?"R\tОжидание Phoenix\tСкопируйте код в плагин, чтобы начать.":"R\tНет записей\tПроверьте фильтр и голосовой канал.");
        if(old>=0 && old<list.Items.Count) list.TopIndex=old;
        list.EndUpdate();
    }
    void DrawRow(object sender,DrawItemEventArgs e){
        if(e.Index<0 || e.Index>=list.Items.Count)return;
        string[] parts=list.Items[e.Index].ToString().Split('\t');
        var rect=e.Bounds;rect.Height-=4;
        using(var brush=new SolidBrush((e.State&DrawItemState.Selected)!=0?Color.FromArgb(54,62,82):card))
            e.Graphics.FillRectangle(brush,rect);
        var flags=TextFormatFlags.NoPrefix|TextFormatFlags.SingleLine|TextFormatFlags.EndEllipsis;
        using(var bold=Face(10,true))TextRenderer.DrawText(e.Graphics,parts[1],bold,new Rectangle(10,rect.Y+5,rect.Width-20,21),Color.White,flags);
        TextRenderer.DrawText(e.Graphics,parts[2],Font,new Rectangle(10,rect.Y+27,rect.Width-20,21),Color.LightSteelBlue,flags);
    }
    void LoadPrefs(){
        try{
            var v=File.ReadAllLines(settings);
            var rect=new Rectangle(int.Parse(v[0]),int.Parse(v[1]),int.Parse(v[2]),int.Parse(v[3]));
            if(Screen.AllScreens.Any(s=>s.WorkingArea.Contains(rect))){StartPosition=FormStartPosition.Manual;Bounds=rect;}
            top.Checked=v[4]=="1";sound.Checked=v[5]=="1";
            if(v.Length>7)hot.Checked=v[7]=="1";
            if(v.Length>6 && v[6].Length>3 && v[6][1]==':' && v[6].EndsWith(".wav",StringComparison.OrdinalIgnoreCase) && File.Exists(v[6]))wav=v[6];
        }catch{}
    }
    void SavePrefs(){
        try{
            var r=WindowState==FormWindowState.Normal?Bounds:RestoreBounds;
            Directory.CreateDirectory(Path.GetDirectoryName(settings));
            File.WriteAllLines(settings,new[]{r.X.ToString(),r.Y.ToString(),r.Width.ToString(),r.Height.ToString(),top.Checked?"1":"0",sound.Checked?"1":"0",wav,hot.Checked?"1":"0"});
        }catch{}
    }
    [STAThread] static void Main(){Application.EnableVisualStyles();Application.Run(new RadarWindow());}
}
