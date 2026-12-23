use sunbird::plugin::{host, http, voice};
struct RadarVoice;
const KEY: &str = env!("RADAR_LOCAL_KEY");
async fn exchange(body: String) -> Option<String> {
    let res = http::fetch(http::Request {
        method: http::Method::Post,
        url: "http://127.0.0.1:41827/voice".into(),
        headers: vec![("X-VoiceRadar".into(), KEY[..32].into())],
        body: Some(body.into_bytes()),
    })
    .await
    .ok()?;
    if res.status != 200 {
        return None;
    }
    let text = String::from_utf8(res.body).ok()?;
    Some(text.strip_prefix(&KEY[32..])?.trim().to_string())
}
fn reason(error: voice::VoiceError) -> &'static str {
    match error {
        voice::VoiceError::NotOnThisPlatform => "unsupported",
        voice::VoiceError::NotConnected => "disconnected",
        voice::VoiceError::BadArgument => "invalid",
        voice::VoiceError::Failed => "engine",
    }
}
async fn execute(cmd: &str, account: u64) -> Result<(), &'static str> {
    let a: Vec<_> = cmd.split_ascii_whitespace().collect();
    if a.len() != 5 {
        return Err("invalid");
    }
    if host::current_user() != Some(account) {
        return Err("account");
    }
    let num = |n: usize| a[n].parse::<u64>().map_err(|_| "invalid");
    let guild = num(1)?;
    let channel = num(2)?;
    let user = num(3)?;
    let value = num(4)?;
    if guild == 0 || channel == 0 || user == 0 || user == account {
        return Err("invalid");
    }
    if a[0] == "join" {
        return voice::join(Some(guild), channel).await.map_err(reason);
    }
    let state = voice::state().await.map_err(reason)?;
    if state.channel != Some(channel)
        || state.guild != Some(guild)
        || host::current_user() != Some(account)
    {
        return Err("changed");
    }
    match a[0] {
        "volume" if value <= 200 => voice::set_local_volume(user, value as u32).await,
        "mute" if value <= 1 => voice::set_local_mute(user, value == 1).await,
        "video" if value <= 1 => voice::set_local_video_off(user, value == 1).await,
        _ => return Err("invalid"),
    }
    .map_err(reason)
}
#[sunbird_sdk::plugin(
 platform:"desktop",
 grants:[http,voice],
 enabled:true,
 description:"VoiceRadar local voice controls for HaloCord Phoenix. Connects only to the local VoiceRadar window.",
 version:"0.2.0",
 author:"VoiceRadar",
)]
impl Plugin for RadarVoice {
    async fn init() -> Result<(), String> {
        host::defer(1, 0);
        Ok(())
    }
    async fn deferred(_tag: u32, _id: u64) {
        let mut wait = 1600;
        if let Some(account) = host::current_user() {
            if let Some(cmd) = exchange(format!("poll2 {account}")).await {
                wait = 450;
                if cmd == "probe" {
                    let code = match voice::state().await {
                        Ok(state) if state.connected => "connected",
                        Ok(_) => "disconnected",
                        Err(e) => reason(e),
                    };
                    if host::current_user() == Some(account) {
                        let _ = exchange(format!("probe-{code} {account}")).await;
                    }
                } else if !cmd.is_empty() {
                    let result = match execute(&cmd, account).await {
                        Ok(()) => "ok",
                        Err(code) => code,
                    };
                    let _ = exchange(format!("{result} {account}")).await;
                }
            }
        }
        host::sleep(wait).await;
        host::defer(1, 0);
    }
}
