//! Windows：录制产物 `.ts` → `.mp4` 无损转封装（纯 Rust，零外部依赖）。
//!
//! ## 为什么不用外部 ffmpeg / AVFoundation
//!   · macOS 走 AVFoundation（`remux.rs`，系统自带）。Windows 没有对应的一行式 API：
//!     Media Foundation 的 SinkWriter 只能「重编码」或有严格输入要求，不是无损搬运；
//!   · 打包 `ffmpeg.exe` 会把安装包再撑大几十 MB、还要再背一份 GPL 二进制与 PATH 问题；
//!   · libmpv 的编码模式在 libmpv 里不可用（mac 侧 `remux.rs` 头注释已记录过实测）。
//!
//! 录制源是 `stream-record`（MPEG-TS 字节级落盘），实际内容就是「H.264 视频 + AAC 音频」。
//! 转封装只做搬运，不解码不重编码：拆 TS → 取 PES → Annex-B 转 AVCC（视频）/ 去 ADTS 头（音频）
//! → 按 MP4 box 规范写 `ftyp + mdat + moov`。
//!
//! ## 判据（与 mac 侧一致）
//!   输出开头必须是 `ftyp`，`moov` 里同时有 `avc1`（视频轨）与 `mp4a`（音频轨，源有音频时），
//!   且 `mdat` 里的样本数量 = 表里的样本数。任何一步不满足都返回 `Err`——调用方保留 `.ts`。
//!
//! ## 支持的输入（Fail-closed）
//!   · 视频：H.264（stream_type 0x1B）。HEVC（0x24）/ MPEG-2（0x02）等一律返回 `Err`，保留 `.ts`；
//!   · 音频：AAC-ADTS（0x0F）→ `mp4a`；其它音频类型（AC-3 等）忽略该音轨，只产出视频轨；
//!   · 首个关键帧之前的视频帧与更早的音频丢弃（MP4 从 IDR 起播才干净）；
//!   · 每个 PES 视为一个访问单元（广播 TS 的常规形态；`stream-record` 不会合并多帧）。
//!
//! ## 流式写盘
//!   录一场 2 小时的直播可能有几个 GB，不能整段读进内存：
//!   先写 `ftyp` + 64 位长度 `mdat` 头（先占位），样本边拆边写，最后回头补 `mdat` 长度、追加 `moov`。
//!   每个样本一个 chunk（`stsc` 一条、`co64` 一项），实现最简、播放器全认。

#![cfg(windows)]

use std::fs::File;
use std::io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::Path;

/// 转封装结果说明（写进 tick.log）。
pub fn to_mp4(ts: &Path, mp4: &Path, log: &dyn Fn(&str)) -> Result<&'static str, String> {
    let f = File::open(ts).map_err(|e| format!("打不开录制文件：{e}"))?;
    let mut r = BufReader::with_capacity(1 << 20, f);
    let out_f = File::create(mp4).map_err(|e| format!("创建 mp4 失败：{e}"))?;
    let mut w = BufWriter::with_capacity(1 << 20, out_f);

    // ---- ftyp + mdat 占位 ----
    let ftyp = build_ftyp();
    w.write_all(&ftyp).map_err(io_err)?;
    // mdat：size=1 表示后面跟 64 位 largesize；先写 0，全部样本写完再回填
    w.write_all(&[0, 0, 0, 1, b'm', b'd', b'a', b't']).map_err(io_err)?;
    w.write_all(&[0u8; 8]).map_err(io_err)?;
    // largesize 字段在 mdat box 头之后（ftyp 之后 8 字节）——不是文件偏移 8！
    // 第一版写成 8，结果把 ftyp 的兼容品牌改成了长度值、mdat 的 largesize 还是 0：
    // 开头的 `ftyp` 还在，但任何解析器走到 mdat 都会得到 size=0（真机录完的文件打不开）。
    let mdat_largesize_pos: u64 = (ftyp.len() + 8) as u64;
    let mut pos: u64 = (ftyp.len() + 16) as u64;

    let mut dm = Demux::new();
    let mut pkt = [0u8; 188];
    loop {
        match r.read_exact(&mut pkt) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(format!("读 .ts 失败：{e}")),
        }
        if pkt[0] != 0x47 {
            // 失去同步：逐字节找下一个 0x47（录制文件起头偶尔有半截包）
            continue;
        }
        dm.feed(&pkt, &mut w, &mut pos)?;
        if dm.fatal.is_some() {
            break;
        }
    }
    dm.flush(&mut w, &mut pos)?;
    if let Some(e) = dm.fatal {
        drop(w);
        let _ = std::fs::remove_file(mp4);
        return Err(e);
    }
    let v = dm.video.ok_or_else(|| {
        let _ = std::fs::remove_file(mp4);
        "录制文件里没有找到 H.264 视频流".to_string()
    })?;
    if v.samples.is_empty() {
        drop(w);
        let _ = std::fs::remove_file(mp4);
        return Err("没有解出可用的视频关键帧".into());
    }
    // 补 mdat 长度
    let payload = pos - (ftyp.len() as u64 + 16);
    let large = 16 + payload;
    w.flush().map_err(io_err)?;
    let mut f = w.into_inner().map_err(|e| format!("落盘失败：{e}"))?;
    f.seek(SeekFrom::Start(mdat_largesize_pos)).map_err(io_err)?;
    f.write_all(&large.to_be_bytes()).map_err(io_err)?;
    f.seek(SeekFrom::End(0)).map_err(io_err)?;
    let moov = build_moov(&v, dm.audio.as_ref());
    f.write_all(&moov).map_err(io_err)?;
    f.flush().map_err(io_err)?;

    let a_note = match &dm.audio {
        Some(a) => format!("{} 帧 AAC", a.samples.len()),
        None => "无音轨".to_string(),
    };
    log(&format!(
        "[remux] 完成：视频 {} 帧（H.264 {}，{} 关键帧）/ {a_note}，{} 字节",
        v.samples.len(),
        v.mode_note(),
        v.samples.iter().filter(|s| s.key).count(),
        std::fs::metadata(mp4).map(|m| m.len()).unwrap_or(0)
    ));
    Ok("passthrough")
}

fn io_err(e: std::io::Error) -> String {
    format!("写 mp4 失败：{e}")
}

// ============================ 解复用 ============================

struct Sample {
    off: u64,
    len: u32,
    /// 相对首个关键帧 DTS 的 90kHz 时间（可能为 0）
    pts: i64,
    dts: i64,
    key: bool,
}

struct VTrack {
    sps: Vec<u8>,
    pps: Vec<u8>,
    samples: Vec<Sample>,
}

impl VTrack {
    fn mode_note(&self) -> String {
        let (p, c, l) = (
            self.sps.get(1).copied().unwrap_or(0),
            self.sps.get(2).copied().unwrap_or(0),
            self.sps.get(3).copied().unwrap_or(0),
        );
        format!("{p:#04x}/{c:#04x}/{l:#04x}")
    }
}

struct ATrack {
    asc: Vec<u8>,
    sr: u32,
    ch: u16,
    samples: Vec<Sample>,
}

struct PesAcc {
    buf: Vec<u8>,
    started: bool,
}

struct Demux {
    pat_pid: Option<u16>,
    pmt_pid: Option<u16>,
    video_pid: Option<u16>,
    audio_pid: Option<u16>,
    saw_hevc: bool,
    pcr_hint: u16,
    pes: std::collections::HashMap<u16, PesAcc>,
    video: Option<VTrack>,
    audio: Option<ATrack>,
    /// 视频：是否已经见到首个关键帧（之后的音频才写盘）
    video_started: bool,
    key_dts_raw: Option<i64>,
    /// 未开始的音频先攒着（每项：字节 + 90kHz pts）
    audio_pending: Vec<(Vec<u8>, i64)>,
    last_unwrap: std::collections::HashMap<u16, i64>,
    /// 音频帧计数（用于没有 PTS 增量时的兜底）
    fatal: Option<String>,
}

impl Demux {
    fn new() -> Self {
        Demux {
            pat_pid: Some(0),
            pmt_pid: None,
            video_pid: None,
            audio_pid: None,
            saw_hevc: false,
            pcr_hint: 0,
            pes: std::collections::HashMap::new(),
            video: None,
            audio: None,
            video_started: false,
            key_dts_raw: None,
            audio_pending: Vec::new(),
            last_unwrap: std::collections::HashMap::new(),
            fatal: None,
        }
    }

    fn feed(&mut self, pkt: &[u8; 188], w: &mut BufWriter<File>, pos: &mut u64) -> Result<(), String> {
        if self.fatal.is_some() {
            return Ok(());
        }
        let pusi = pkt[1] & 0x40 != 0;
        let pid = (((pkt[1] & 0x1F) as u16) << 8) | pkt[2] as u16;
        let afc = (pkt[3] >> 4) & 0x03;
        let mut off = 4usize;
        if afc & 0x02 != 0 {
            let alen = pkt[4] as usize;
            off = 5 + alen;
        }
        if afc & 0x01 == 0 || off >= 188 {
            return Ok(());
        }
        let payload = &pkt[off..];
        if pid == 0x1FFF {
            return Ok(());
        }
        if pid == 0 {
            self.parse_pat(payload);
            return Ok(());
        }
        if Some(pid) == self.pmt_pid {
            self.parse_pmt(payload);
            return Ok(());
        }
        if Some(pid) == self.video_pid || Some(pid) == self.audio_pid {
            if pusi {
                // 上一个 PES 结束：先落盘（要先把 pes 表的可变借用还回去）
                let need_flush = self
                    .pes
                    .get(&pid)
                    .map(|e| e.started && !e.buf.is_empty())
                    .unwrap_or(false);
                if need_flush {
                    let raw = self
                        .pes
                        .get_mut(&pid)
                        .map(|e| std::mem::take(&mut e.buf))
                        .unwrap_or_default();
                    self.finish_pes(pid, &raw, w, pos)?;
                }
                let e = self.pes.entry(pid).or_insert_with(|| PesAcc {
                    buf: Vec::with_capacity(1 << 16),
                    started: false,
                });
                e.buf.clear();
                e.started = true;
                e.buf.extend_from_slice(payload);
            } else if let Some(e) = self.pes.get_mut(&pid) {
                if e.started {
                    e.buf.extend_from_slice(payload);
                }
            }
            if self
                .pes
                .get(&pid)
                .map(|e| e.buf.len() > 8 * 1024 * 1024)
                .unwrap_or(false)
            {
                // 单条 PES 超过 8MB 基本是解析错位了，别把内存吃光
                self.fatal = Some("TS 解析异常（PES 过大）".into());
            }
        }
        Ok(())
    }

    fn parse_pat(&mut self, payload: &[u8]) {
        // pointer_field 之后的 section
        if payload.is_empty() {
            return;
        }
        let p = 1 + payload[0] as usize;
        let s = &payload[p.min(payload.len())..];
        if s.len() < 12 || s[0] != 0x00 {
            return;
        }
        let sec_len = (((s[1] & 0x0F) as usize) << 8) | s[2] as usize;
        let total = 3 + sec_len;
        if s.len() < total || sec_len < 9 {
            return;
        }
        let mut i = 8;
        while i + 4 <= total - 4 {
            let prog = ((s[i] as u16) << 8) | s[i + 1] as u16;
            let pid = (((s[i + 2] & 0x1F) as u16) << 8) | s[i + 3] as u16;
            if prog != 0 {
                self.pmt_pid = Some(pid);
                break;
            }
            i += 4;
        }
    }

    fn parse_pmt(&mut self, payload: &[u8]) {
        if payload.is_empty() {
            return;
        }
        let p = 1 + payload[0] as usize;
        let s = &payload[p.min(payload.len())..];
        if s.len() < 16 || s[0] != 0x02 {
            return;
        }
        let sec_len = (((s[1] & 0x0F) as usize) << 8) | s[2] as usize;
        let total = 3 + sec_len;
        if s.len() < total || sec_len < 13 {
            return;
        }
        self.pcr_hint = (((s[8] & 0x1F) as u16) << 8) | s[9] as u16;
        let info_len = (((s[10] & 0x0F) as usize) << 8) | s[11] as usize;
        let mut i = 12 + info_len;
        let end = total - 4; // 去掉 CRC32
        while i + 5 <= end {
            let stype = s[i];
            let pid = (((s[i + 1] & 0x1F) as u16) << 8) | s[i + 2] as u16;
            let es_len = (((s[i + 3] & 0x0F) as usize) << 8) | s[i + 4] as usize;
            match stype {
                0x1B => {
                    if self.video_pid.is_none() {
                        self.video_pid = Some(pid);
                    }
                }
                0x24 => self.saw_hevc = true,
                0x0F => {
                    if self.audio_pid.is_none() {
                        self.audio_pid = Some(pid);
                    }
                }
                _ => {}
            }
            i += 5 + es_len;
        }
    }

    fn unwrap(&mut self, pid: u16, raw: u64) -> i64 {
        let cur = match self.last_unwrap.get(&pid).copied() {
            None => raw as i64,
            Some(l) => {
                let base = l & 0x1_FFFF_FFFF;
                let mut d = raw as i64 - base;
                if d > (1i64 << 32) {
                    d -= 1i64 << 33;
                }
                if d < -(1i64 << 32) {
                    d += 1i64 << 33;
                }
                l + d
            }
        };
        self.last_unwrap.insert(pid, cur);
        cur
    }

    fn finish_pes(&mut self, pid: u16, raw: &[u8], w: &mut BufWriter<File>, pos: &mut u64) -> Result<(), String> {
        if raw.len() < 9 || raw[0] != 0 || raw[1] != 0 || raw[2] != 1 {
            return Ok(());
        }
        let flags = raw[7];
        let hdr_len = raw[8] as usize;
        let off = 9 + hdr_len;
        if off > raw.len() {
            return Ok(());
        }
        let has_pts = flags & 0x80 != 0;
        let has_dts = flags & 0xC0 == 0xC0;
        let mut pts_raw: Option<u64> = None;
        let mut dts_raw: u64 = 0;
        if has_pts && off >= 9 + hdr_len.min(5) && raw.len() >= 14 {
            let p = &raw[9..14];
            let v = (((p[0] >> 1) & 0x07) as u64) << 30
                | (p[1] as u64) << 22
                | ((p[2] >> 1) as u64) << 15
                | (p[3] as u64) << 7
                | (p[4] >> 1) as u64;
            pts_raw = Some(v);
            dts_raw = v;
            if has_dts && raw.len() >= 19 {
                let q = &raw[14..19];
                let d = (((q[0] >> 1) & 0x07) as u64) << 30
                    | (q[1] as u64) << 22
                    | ((q[2] >> 1) as u64) << 15
                    | (q[3] as u64) << 7
                    | (q[4] >> 1) as u64;
                dts_raw = d;
            }
        }
        let es = &raw[off..];
        if es.is_empty() {
            return Ok(());
        }
        let Some(pts_raw) = pts_raw else {
            return Ok(());
        };
        let pts = self.unwrap(pid, pts_raw);
        let dts = if has_dts { self.unwrap(pid, dts_raw) } else { pts };
        if Some(pid) == self.video_pid {
            self.push_video(es, pts, dts, w, pos)?;
        } else if Some(pid) == self.audio_pid {
            self.push_audio(es, pts, dts, w, pos)?;
        }
        Ok(())
    }

    fn push_video(&mut self, es: &[u8], pts: i64, dts: i64, w: &mut BufWriter<File>, pos: &mut u64) -> Result<(), String> {
        if self.saw_hevc && self.video.is_none() {
            self.fatal = Some("录制内容是 HEVC，暂不支持无损转封装（已保留 .ts，可正常播放）".into());
            return Ok(());
        }
        let nals = split_annexb(es);
        if nals.is_empty() {
            return Ok(());
        }
        let mut idr = false;
        let mut sps_here: Option<Vec<u8>> = None;
        let mut pps_here: Option<Vec<u8>> = None;
        let mut out: Vec<u8> = Vec::with_capacity(es.len());
        for nal in nals {
            let t = nal[0] & 0x1F;
            match t {
                7 => {
                    if sps_here.is_none() {
                        sps_here = Some(nal.to_vec());
                    }
                }
                8 => {
                    if pps_here.is_none() {
                        pps_here = Some(nal.to_vec());
                    }
                }
                // AUD / filler：MP4 里不需要
                9 | 12 => continue,
                5 => {
                    idr = true;
                    out.extend_from_slice(&(nal.len() as u32).to_be_bytes());
                    out.extend_from_slice(nal);
                }
                _ => {
                    out.extend_from_slice(&(nal.len() as u32).to_be_bytes());
                    out.extend_from_slice(nal);
                }
            }
        }
        if self.video.is_none() {
            let (sps, pps) = match (sps_here, pps_here) {
                (Some(a), Some(b)) => (a, b),
                // 参数集还没到：这帧先丢，等下一个带 SPS/PPS 的 PES
                _ => return Ok(()),
            };
            if !idr {
                // 首个参数集出现但还不是 IDR：先记参数集等 IDR
                self.video = Some(VTrack { sps, pps, samples: Vec::new() });
                return Ok(());
            }
            self.video = Some(VTrack { sps, pps, samples: Vec::new() });
        } else if self.video.is_some() {
            // 参数集中途更新（分辨率变化）时以首个为准，避免 avcC 与样本不一致
            let _ = (&sps_here, &pps_here);
        }
        // 还没见到首个关键帧：丢弃非关键帧；IDR 之前可能带了一帧 P
        if !self.video_started {
            if !idr {
                return Ok(());
            }
            self.video_started = true;
            self.key_dts_raw = Some(dts);
        }
        let base = self.key_dts_raw.unwrap_or(dts);
        let (pts_r, dts_r) = (pts - base, dts - base);
        if out.is_empty() {
            return Ok(());
        }
        let off = *pos;
        w.write_all(&out).map_err(io_err)?;
        *pos += out.len() as u64;
        if let Some(v) = self.video.as_mut() {
            v.samples.push(Sample { off, len: out.len() as u32, pts: pts_r, dts: dts_r, key: idr });
        }
        // 首个关键帧落盘后，把之前攒的音频补进来
        if idr && !self.audio_pending.is_empty() {
            let pend = std::mem::take(&mut self.audio_pending);
            let base = self.key_dts_raw.unwrap_or(0);
            if self.audio.is_none() {
                // 音频参数在 push_audio 里建；这里只用已建好的
            }
            for (bytes, a_pts) in pend {
                if a_pts - base < 0 {
                    continue;
                }
                let off = *pos;
                w.write_all(&bytes).map_err(io_err)?;
                *pos += bytes.len() as u64;
                if let Some(a) = self.audio.as_mut() {
                    a.samples.push(Sample {
                        off,
                        len: bytes.len() as u32,
                        pts: a_pts - base,
                        dts: a_pts - base,
                        key: true,
                    });
                }
            }
        }
        Ok(())
    }

    fn push_audio(&mut self, es: &[u8], pts: i64, dts: i64, w: &mut BufWriter<File>, pos: &mut u64) -> Result<(), String> {
        // 一帧可能包含多个 ADTS 帧；逐帧剥离
        let mut i = 0usize;
        let mut frame_idx: u32 = 0;
        while i + 7 <= es.len() {
            if es[i] != 0xFF || (es[i + 1] & 0xF0) != 0xF0 {
                break;
            }
            let protection_absent = es[i + 1] & 0x01;
            let profile = (es[i + 2] >> 6) & 0x03; // AAC object type - 1
            let sr_idx = (es[i + 2] >> 2) & 0x0F;
            let ch_cfg = (((es[i + 2] & 0x01) as u16) << 2) | ((es[i + 3] >> 6) as u16);
            let flen = (((es[i + 3] & 0x03) as usize) << 11)
                | ((es[i + 4] as usize) << 3)
                | ((es[i + 5] >> 5) as usize);
            let hdr = if protection_absent == 1 { 7usize } else { 9usize };
            if flen < hdr || i + flen > es.len() {
                break;
            }
            let raw = &es[i + hdr..i + flen];
            let Some(sr) = adts_sr(sr_idx) else { break };
            if self.audio.is_none() {
                let asc = build_asc(profile + 1, sr_idx, ch_cfg);
                self.audio = Some(ATrack { asc, sr, ch: ch_cfg.max(1), samples: Vec::new() });
            }
            let base = self.key_dts_raw.unwrap_or(pts);
            let a_pts = pts + (frame_idx as i64) * 1024 * 90000 / sr as i64;
            if !self.video_started {
                if self.audio_pending.len() < 4096 {
                    self.audio_pending.push((raw.to_vec(), a_pts));
                }
                frame_idx += 1;
                i += flen;
                continue;
            }
            if a_pts < base {
                frame_idx += 1;
                i += flen;
                continue;
            }
            let off = *pos;
            w.write_all(raw).map_err(io_err)?;
            *pos += raw.len() as u64;
            if let Some(a) = self.audio.as_mut() {
                a.samples.push(Sample {
                    off,
                    len: raw.len() as u32,
                    pts: a_pts - base,
                    dts: a_pts - base,
                    key: true,
                });
            }
            let _ = dts;
            frame_idx += 1;
            i += flen;
        }
        Ok(())
    }

    fn flush(&mut self, w: &mut BufWriter<File>, pos: &mut u64) -> Result<(), String> {
        let pids: Vec<u16> = self.pes.keys().copied().collect();
        for pid in pids {
            if let Some(e) = self.pes.get_mut(&pid) {
                if e.started && !e.buf.is_empty() {
                    let raw = std::mem::take(&mut e.buf);
                    self.finish_pes(pid, &raw, w, pos)?;
                }
            }
        }
        Ok(())
    }
}

fn adts_sr(idx: u8) -> Option<u32> {
    const TABLE: [u32; 13] = [
        96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
    ];
    TABLE.get(idx as usize).copied()
}

/// AudioSpecificConfig（5 字节）：objectType(5) + freqIdx(4) + chanCfg(4) + GASpecificConfig(3=0)
fn build_asc(obj: u8, sr_idx: u8, ch: u16) -> Vec<u8> {
    let mut v = [0u8; 5];
    v[0] = (obj << 3) | ((sr_idx >> 1) & 0x07);
    v[1] = ((sr_idx & 0x01) << 7) | (((ch as u8) & 0x0F) << 3);
    v[2] = 0;
    v[3] = 0;
    v[4] = 0;
    v.to_vec()
}

/// 按 Annex-B 起始码拆 NAL（去掉尾部的零填充）。
fn split_annexb(es: &[u8]) -> Vec<&[u8]> {
    let mut out = Vec::new();
    let n = es.len();
    let mut i = 0usize;
    let mut start: Option<usize> = None;
    while i + 2 < n {
        if es[i] == 0 && es[i + 1] == 0 && es[i + 2] == 1 {
            if let Some(st) = start {
                out.push(trim_zeros(&es[st..i]));
            }
            i += 3;
            start = Some(i);
        } else {
            i += 1;
        }
    }
    if let Some(st) = start {
        out.push(trim_zeros(&es[st..]));
    }
    out.retain(|s| !s.is_empty());
    out
}

fn trim_zeros(s: &[u8]) -> &[u8] {
    let mut e = s.len();
    while e > 0 && s[e - 1] == 0 {
        e -= 1;
    }
    &s[..e]
}

// ============================ MP4 写出 ============================

fn build_ftyp() -> Vec<u8> {
    let mut p = Vec::new();
    p.extend_from_slice(b"isom");
    p.extend_from_slice(&0x200u32.to_be_bytes());
    for t in [b"isom", b"iso2", b"avc1", b"mp41"] {
        p.extend_from_slice(t);
    }
    mp4box(b"ftyp", &p)
}

fn mp4box(tag: &[u8; 4], payload: &[u8]) -> Vec<u8> {
    let mut v = Vec::with_capacity(8 + payload.len());
    v.extend_from_slice(&((8 + payload.len()) as u32).to_be_bytes());
    v.extend_from_slice(tag);
    v.extend_from_slice(payload);
    v
}

fn full(tag: &[u8; 4], version: u8, flags: u32, payload: &[u8]) -> Vec<u8> {
    let mut p = Vec::with_capacity(4 + payload.len());
    p.push(version);
    p.extend_from_slice(&flags.to_be_bytes()[1..]);
    p.extend_from_slice(payload);
    mp4box(tag, &p)
}

fn u16b(v: &mut Vec<u8>, x: u16) {
    v.extend_from_slice(&x.to_be_bytes());
}
fn u32b(v: &mut Vec<u8>, x: u32) {
    v.extend_from_slice(&x.to_be_bytes());
}
fn u64b(v: &mut Vec<u8>, x: u64) {
    v.extend_from_slice(&x.to_be_bytes());
}

fn matrix(v: &mut Vec<u8>) {
    for x in [0x00010000u32, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000] {
        u32b(v, x);
    }
}

/// 把 (值, 持续量) 列表压成 RLE 表（stts / ctts）。
fn rle(pairs: &[(i64, i64)]) -> Vec<(u32, i64)> {
    let mut out: Vec<(u32, i64)> = Vec::new();
    for &(cnt, val) in pairs {
        for _ in 0..cnt {
            if let Some(last) = out.last_mut() {
                if last.1 == val {
                    last.0 += 1;
                    continue;
                }
            }
            out.push((1, val));
        }
    }
    out
}

fn build_moov(v: &VTrack, a: Option<&ATrack>) -> Vec<u8> {
    let movie_ts = 1000u32;
    // 视频时长（90kHz）：最后 DTS + 估计帧长
    let v_last_dur = {
        if v.samples.len() >= 2 {
            (v.samples[v.samples.len() - 1].dts - v.samples[v.samples.len() - 2].dts).max(1)
        } else {
            3000
        }
    };
    let v_dur90 = v.samples.last().map(|s| s.dts + v_last_dur).unwrap_or(0).max(0) as u64;
    let v_dur_ms = v_dur90 * movie_ts as u64 / 90000;
    let (a_dur_ms, a_track_dur) = match a {
        Some(t) => {
            let d = (t.samples.len() as u64) * 1024;
            (d * movie_ts as u64 / t.sr.max(1) as u64, d)
        }
        None => (0, 0),
    };
    let movie_dur = v_dur_ms.max(a_dur_ms);

    let mut moov_p = Vec::new();
    // mvhd
    {
        let mut p = Vec::new();
        u32b(&mut p, 0);
        u32b(&mut p, 0);
        u32b(&mut p, movie_ts);
        u32b(&mut p, movie_dur.min(u32::MAX as u64) as u32);
        u32b(&mut p, 0x00010000);
        u16b(&mut p, 0x0100);
        p.extend_from_slice(&[0u8; 10]);
        matrix(&mut p);
        p.extend_from_slice(&[0u8; 24]);
        u32b(&mut p, if a.is_some() { 3 } else { 2 });
        let b = full(b"mvhd", 0, 0, &p);
        moov_p.extend_from_slice(&b);
    }
    moov_p.extend_from_slice(&trak_video(v, movie_ts, v_dur_ms, v_dur90, v_last_dur));
    if let Some(t) = a {
        moov_p.extend_from_slice(&trak_audio(t, movie_ts, a_dur_ms, a_track_dur));
    }
    mp4box(b"moov", &moov_p)
}

fn trak_video(v: &VTrack, _movie_ts: u32, dur_ms: u64, dur_track: u64, last_dur: i64) -> Vec<u8> {
    let track_id = 1u32;
    let w = sps_dim(&v.sps).map(|(w, _)| w).unwrap_or(1920);
    let h = sps_dim(&v.sps).map(|(_, h)| h).unwrap_or(1080);
    let mut trak = Vec::new();
    // tkhd
    {
        let mut p = Vec::new();
        u32b(&mut p, 0);
        u32b(&mut p, 0);
        u32b(&mut p, track_id);
        u32b(&mut p, 0);
        u32b(&mut p, dur_ms.min(u32::MAX as u64) as u32);
        p.extend_from_slice(&[0u8; 8]);
        u16b(&mut p, 0);
        u16b(&mut p, 0);
        u16b(&mut p, 0);
        u16b(&mut p, 0);
        matrix(&mut p);
        u32b(&mut p, (w as u32) << 16);
        u32b(&mut p, (h as u32) << 16);
        trak.extend_from_slice(&full(b"tkhd", 0, 0x000007, &p));
    }
    // edts/elst 不做：PTS 已归零到首个关键帧
    // mdia
    let mut mdia = Vec::new();
    {
        let mut p = Vec::new();
        u32b(&mut p, 0);
        u32b(&mut p, 0);
        u32b(&mut p, 90000);
        u32b(&mut p, dur_track.min(u32::MAX as u64) as u32);
        u16b(&mut p, 0x55C4); // und
        u16b(&mut p, 0);
        mdia.extend_from_slice(&full(b"mdhd", 0, 0, &p));
    }
    {
        let mut p = Vec::new();
        u32b(&mut p, 0);
        p.extend_from_slice(b"vide");
        p.extend_from_slice(&[0u8; 12]);
        p.extend_from_slice(b"VideoHandler\0");
        mdia.extend_from_slice(&full(b"hdlr", 0, 0, &p));
    }
    let mut minf = Vec::new();
    {
        let mut p = Vec::new();
        u16b(&mut p, 0);
        p.extend_from_slice(&[0u8; 6]);
        minf.extend_from_slice(&full(b"vmhd", 0, 1, &p));
    }
    minf.extend_from_slice(&dinf());
    // stbl
    let mut stbl = Vec::new();
    stbl.extend_from_slice(&stsd_video(v, w, h));
    {
        // stts
        let mut pairs = Vec::new();
        for i in 0..v.samples.len() {
            let d = if i + 1 < v.samples.len() {
                (v.samples[i + 1].dts - v.samples[i].dts).max(1)
            } else {
                last_dur.max(1)
            };
            pairs.push((1i64, d));
        }
        let r = rle(&pairs);
        let mut p = Vec::new();
        u32b(&mut p, r.len() as u32);
        for (c, d) in &r {
            u32b(&mut p, *c);
            u32b(&mut p, *d as u32);
        }
        stbl.extend_from_slice(&full(b"stts", 0, 0, &p));
    }
    // ctts（有 B 帧时 PTS≠DTS）
    {
        let offs: Vec<i64> = v.samples.iter().map(|s| s.pts - s.dts).collect();
        if offs.iter().any(|&x| x != 0) {
            let min = *offs.iter().min().unwrap_or(&0);
            let neg = min < 0;
            let pairs: Vec<(i64, i64)> = offs.iter().map(|&x| (1i64, x)).collect();
            let r = rle(&pairs);
            let mut p = Vec::new();
            u32b(&mut p, r.len() as u32);
            for (c, val) in &r {
                u32b(&mut p, *c);
                if neg {
                    u32b(&mut p, (*val as i32) as u32);
                } else {
                    u32b(&mut p, *val as u32);
                }
            }
            stbl.extend_from_slice(&full(b"ctts", if neg { 1 } else { 0 }, 0, &p));
        }
    }
    // stss
    let keys: Vec<u32> = v
        .samples
        .iter()
        .enumerate()
        .filter(|(_, s)| s.key)
        .map(|(i, _)| (i + 1) as u32)
        .collect();
    if keys.len() != v.samples.len() {
        let mut p = Vec::new();
        u32b(&mut p, keys.len() as u32);
        for k in &keys {
            u32b(&mut p, *k);
        }
        stbl.extend_from_slice(&full(b"stss", 0, 0, &p));
    }
    // stsc：每样本一个 chunk
    {
        let mut p = Vec::new();
        u32b(&mut p, 1);
        u32b(&mut p, 1);
        u32b(&mut p, 1);
        u32b(&mut p, 1);
        stbl.extend_from_slice(&full(b"stsc", 0, 0, &p));
    }
    // stsz
    {
        let mut p = Vec::new();
        u32b(&mut p, 0);
        u32b(&mut p, v.samples.len() as u32);
        for s in &v.samples {
            u32b(&mut p, s.len);
        }
        stbl.extend_from_slice(&full(b"stsz", 0, 0, &p));
    }
    stbl.extend_from_slice(&co64(&v.samples));
    minf.extend_from_slice(&mp4box(b"stbl", &stbl));
    mdia.extend_from_slice(&mp4box(b"minf", &minf));
    trak.extend_from_slice(&mp4box(b"mdia", &mdia));
    mp4box(b"trak", &trak)
}

fn co64(samples: &[Sample]) -> Vec<u8> {
    let mut p = Vec::new();
    u32b(&mut p, samples.len() as u32);
    for s in samples {
        u64b(&mut p, s.off);
    }
    full(b"co64", 0, 0, &p)
}

fn dinf() -> Vec<u8> {
    let mut url = full(b"url ", 0, 1, &[]);
    let mut dref_p = Vec::new();
    u32b(&mut dref_p, 1);
    dref_p.append(&mut url);
    let dref = full(b"dref", 0, 0, &dref_p);
    mp4box(b"dinf", &dref)
}

fn stsd_video(v: &VTrack, w: u16, h: u16) -> Vec<u8> {
    let mut avc1 = Vec::new();
    avc1.extend_from_slice(&[0u8; 6]);
    u16b(&mut avc1, 1); // data_reference_index
    avc1.extend_from_slice(&[0u8; 16]);
    u16b(&mut avc1, w);
    u16b(&mut avc1, h);
    u32b(&mut avc1, 0x0048_0000);
    u32b(&mut avc1, 0x0048_0000);
    u32b(&mut avc1, 0);
    u16b(&mut avc1, 1);
    avc1.extend_from_slice(&[0u8; 32]);
    u16b(&mut avc1, 0x0018);
    u16b(&mut avc1, 0xFFFF);
    // avcC
    let mut c = Vec::new();
    c.push(1);
    c.push(v.sps.get(1).copied().unwrap_or(0x4D));
    c.push(v.sps.get(2).copied().unwrap_or(0x40));
    c.push(v.sps.get(3).copied().unwrap_or(0x1F));
    c.push(0xFF); // reserved 6 + lengthSizeMinusOne=3
    c.push(0xE1); // reserved 3 + numSPS=1
    u16b(&mut c, v.sps.len() as u16);
    c.extend_from_slice(&v.sps);
    c.push(1);
    u16b(&mut c, v.pps.len() as u16);
    c.extend_from_slice(&v.pps);
    avc1.extend_from_slice(&mp4box(b"avcC", &c));
    let avc1 = mp4box(b"avc1", &avc1);

    let mut p = Vec::new();
    u32b(&mut p, 1);
    p.extend_from_slice(&avc1);
    full(b"stsd", 0, 0, &p)
}

fn stsd_audio(t: &ATrack) -> Vec<u8> {
    let mut mp4a = Vec::new();
    mp4a.extend_from_slice(&[0u8; 6]);
    u16b(&mut mp4a, 1);
    mp4a.extend_from_slice(&[0u8; 8]);
    u16b(&mut mp4a, t.ch);
    u16b(&mut mp4a, 16);
    u16b(&mut mp4a, 0);
    u16b(&mut mp4a, 0);
    u32b(&mut mp4a, t.sr << 16);
    // esds
    let mut es = Vec::new();
    // ES_Descriptor
    let mut es_body = Vec::new();
    es_body.extend_from_slice(&[0x00, 0x00]); // ES_ID
    es_body.push(0); // flags
    // DecoderConfigDescriptor
    let mut dcd = Vec::new();
    dcd.push(0x40); // MPEG-4 Audio
    dcd.push(0x15); // streamType=audio(5)<<2 | upstream=0 | reserved=1
    dcd.extend_from_slice(&[0, 0, 0]); // bufferSizeDB
    dcd.extend_from_slice(&[0, 0, 0, 0]); // maxBitrate
    dcd.extend_from_slice(&[0, 0, 0, 0]); // avgBitrate
    let mut dsi = Vec::new();
    dsi.push(0x05);
    dsi.push(t.asc.len() as u8);
    dsi.extend_from_slice(&t.asc);
    dcd.extend_from_slice(&dsi);
    es_body.push(0x04);
    es_body.push(dcd.len() as u8);
    es_body.extend_from_slice(&dcd);
    // SLConfigDescriptor
    es_body.extend_from_slice(&[0x06, 0x01, 0x02]);
    es.push(0x03);
    es.push(es_body.len() as u8);
    es.extend_from_slice(&es_body);
    mp4a.extend_from_slice(&full(b"esds", 0, 0, &es));
    let mp4a = mp4box(b"mp4a", &mp4a);

    let mut p = Vec::new();
    u32b(&mut p, 1);
    p.extend_from_slice(&mp4a);
    full(b"stsd", 0, 0, &p)
}

fn trak_audio(t: &ATrack, _movie_ts: u32, dur_ms: u64, dur_track: u64) -> Vec<u8> {
    let track_id = 2u32;
    let mut trak = Vec::new();
    {
        let mut p = Vec::new();
        u32b(&mut p, 0);
        u32b(&mut p, 0);
        u32b(&mut p, track_id);
        u32b(&mut p, 0);
        u32b(&mut p, dur_ms.min(u32::MAX as u64) as u32);
        p.extend_from_slice(&[0u8; 8]);
        u16b(&mut p, 0);
        u16b(&mut p, 0);
        u16b(&mut p, 0x0100); // volume 1.0
        u16b(&mut p, 0);
        matrix(&mut p);
        u32b(&mut p, 0);
        u32b(&mut p, 0);
        trak.extend_from_slice(&full(b"tkhd", 0, 0x000007, &p));
    }
    let mut mdia = Vec::new();
    {
        let mut p = Vec::new();
        u32b(&mut p, 0);
        u32b(&mut p, 0);
        u32b(&mut p, t.sr);
        u32b(&mut p, dur_track.min(u32::MAX as u64) as u32);
        u16b(&mut p, 0x55C4);
        u16b(&mut p, 0);
        mdia.extend_from_slice(&full(b"mdhd", 0, 0, &p));
    }
    {
        let mut p = Vec::new();
        u32b(&mut p, 0);
        p.extend_from_slice(b"soun");
        p.extend_from_slice(&[0u8; 12]);
        p.extend_from_slice(b"SoundHandler\0");
        mdia.extend_from_slice(&full(b"hdlr", 0, 0, &p));
    }
    let mut minf = Vec::new();
    {
        let mut p = Vec::new();
        u16b(&mut p, 0);
        u16b(&mut p, 0);
        minf.extend_from_slice(&full(b"smhd", 0, 0, &p));
    }
    minf.extend_from_slice(&dinf());
    let mut stbl = Vec::new();
    stbl.extend_from_slice(&stsd_audio(t));
    {
        let mut p = Vec::new();
        u32b(&mut p, 1);
        u32b(&mut p, t.samples.len() as u32);
        u32b(&mut p, 1024);
        stbl.extend_from_slice(&full(b"stts", 0, 0, &p));
    }
    {
        let mut p = Vec::new();
        u32b(&mut p, 1);
        u32b(&mut p, 1);
        u32b(&mut p, 1);
        u32b(&mut p, 1);
        stbl.extend_from_slice(&full(b"stsc", 0, 0, &p));
    }
    {
        let mut p = Vec::new();
        u32b(&mut p, 0);
        u32b(&mut p, t.samples.len() as u32);
        for s in &t.samples {
            u32b(&mut p, s.len);
        }
        stbl.extend_from_slice(&full(b"stsz", 0, 0, &p));
    }
    stbl.extend_from_slice(&co64(&t.samples));
    minf.extend_from_slice(&mp4box(b"stbl", &stbl));
    mdia.extend_from_slice(&mp4box(b"minf", &minf));
    trak.extend_from_slice(&mp4box(b"mdia", &mdia));
    mp4box(b"trak", &trak)
}

/// 从 SPS 里读宽高（仅用于 tkhd 的显示尺寸；解不出来就回落到 1920×1080）。
fn sps_dim(sps: &[u8]) -> Option<(u16, u16)> {
    if sps.len() < 4 {
        return None;
    }
    // 去掉 NAL 头（1 字节）与 NAL 头之后可能的防竞争字节，再按 EBSP→RBSP 做位读
    let mut rbsp = Vec::with_capacity(sps.len());
    let mut zeros = 0;
    for &b in &sps[1..] {
        if zeros == 2 && b == 0x03 {
            zeros = 0;
            continue;
        }
        rbsp.push(b);
        if b == 0 {
            zeros += 1;
        } else {
            zeros = 0;
        }
    }
    let mut br = BitReader { data: &rbsp, bit: 0 };
    let profile = br.bits(8)?;
    let _constraints = br.bits(8)?;
    let _level = br.bits(8)?;
    let _sps_id = br.ue()?;
    let mut chroma_format_idc = 1u32;
    if matches!(profile, 100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135) {
        chroma_format_idc = br.ue()?;
        if chroma_format_idc == 3 {
            let _ = br.bits(1);
        }
        let _ = br.ue()?; // bit_depth_luma_minus8
        let _ = br.ue()?; // bit_depth_chroma_minus8
        let _ = br.bits(1); // qpprime_y_zero_transform_bypass_flag
        let seq_scaling = br.bits(1)?;
        if seq_scaling == 1 {
            let cnt = if chroma_format_idc != 3 { 8 } else { 12 };
            for i in 0..cnt {
                if br.bits(1)? == 1 {
                    let size = if i < 6 { 16 } else { 64 };
                    let mut last = 8i32;
                    let mut next = 8i32;
                    for _ in 0..size {
                        if next != 0 {
                            let delta = br.se()?;
                            next = (last + delta + 256) % 256;
                        }
                        last = if next == 0 { last } else { next };
                    }
                }
            }
        }
    }
    let _log2_max_frame_num = br.ue()?;
    let poc_type = br.ue()?;
    if poc_type == 0 {
        let _ = br.ue()?;
    } else if poc_type == 1 {
        let _ = br.bits(1);
        let _ = br.se()?;
        let _ = br.se()?;
        let n = br.ue()?;
        for _ in 0..n.min(256) {
            let _ = br.se()?;
        }
    }
    let _max_num_ref_frames = br.ue()?;
    let _ = br.bits(1);
    let w_mbs = br.ue()? + 1;
    let h_map = br.ue()? + 1;
    let frame_mbs_only = br.bits(1)?;
    if frame_mbs_only == 0 {
        let _ = br.bits(1);
    }
    let _ = br.bits(1); // direct_8x8_inference_flag
    let (mut cw, mut ch) = (16u32, 16u32);
    let (crop_l, crop_r, crop_t, crop_b);
    if br.bits(1)? == 1 {
        crop_l = br.ue()?;
        crop_r = br.ue()?;
        crop_t = br.ue()?;
        crop_b = br.ue()?;
    } else {
        crop_l = 0;
        crop_r = 0;
        crop_t = 0;
        crop_b = 0;
    }
    let (sub_w, sub_h) = match chroma_format_idc {
        0 => (1u32, 1u32), // 4:0:0
        2 => (2, 1),       // 4:2:2
        3 => (1, 1),       // 4:4:4
        _ => (2, 2),
    };
    let _ = (cw, ch);
    cw = w_mbs * 16;
    ch = h_map * 16 * if frame_mbs_only == 1 { 1 } else { 2 };
    let _ = sub_h;
    let cw = cw.saturating_sub((crop_l + crop_r) * sub_w);
    let ch = ch.saturating_sub((crop_t + crop_b) * sub_w * if frame_mbs_only == 1 { 1 } else { 2 });
    if cw == 0 || ch == 0 {
        return None;
    }
    Some((cw.min(u16::MAX as u32) as u16, ch.min(u16::MAX as u32) as u16))
}

struct BitReader<'a> {
    data: &'a [u8],
    bit: usize,
}
impl<'a> BitReader<'a> {
    fn bits(&mut self, n: usize) -> Option<u32> {
        let mut v = 0u32;
        for _ in 0..n {
            let byte = *self.data.get(self.bit / 8)?;
            let b = (byte >> (7 - (self.bit % 8))) & 1;
            v = (v << 1) | b as u32;
            self.bit += 1;
        }
        Some(v)
    }
    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0;
        loop {
            let b = self.bits(1)?;
            if b == 1 {
                break;
            }
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        if zeros == 0 {
            return Some(0);
        }
        let rest = self.bits(zeros)?;
        Some((1u32 << zeros) - 1 + rest)
    }
    fn se(&mut self) -> Option<i32> {
        let u = self.ue()?;
        if u % 2 == 0 {
            Some(-((u / 2) as i32))
        } else {
            Some(((u + 1) / 2) as i32)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unhex(s: &str) -> Vec<u8> {
        let b = s.as_bytes();
        let mut out = Vec::with_capacity(b.len() / 2);
        let mut i = 0;
        while i + 1 < b.len() {
            let hi = (b[i] as char).to_digit(16).expect("hex") as u8;
            let lo = (b[i + 1] as char).to_digit(16).expect("hex") as u8;
            out.push((hi << 4) | lo);
            i += 2;
        }
        out
    }

    /// 真机样本（libx264，640×360）里拆出来的参数集，防止 SPS 解析被改坏。
    const SPS_HEX: &str = "6764001eacd940a02ff97016a04040c800000300080005dc0078b16cb0";
    const PPS_HEX: &str = "68ebe3cb22c0";

    #[test]
    fn sps_dim_reads_real_sps() {
        let sps = unhex(SPS_HEX);
        assert_eq!(sps[0] & 0x1F, 7);
        assert_eq!(sps_dim(&sps), Some((640, 360)));
        // 太短 / 垃圾数据不能 panic，只能返回 None
        assert_eq!(sps_dim(&[0x67, 0x64]), None);
        assert!(sps_dim(&[0x67, 0x42, 0x00, 0x1e, 0x00]).is_none());
    }

    #[test]
    fn ftyp_lists_expected_brands() {
        let ftyp = build_ftyp();
        assert_eq!(ftyp.len(), 32);
        assert_eq!(&ftyp[4..8], b"ftyp");
        assert_eq!(&ftyp[8..12], b"isom");
        for brand in [b"isom", b"iso2", b"avc1", b"mp41"] {
            assert!(ftyp[16..].chunks(4).any(|c| c == brand), "missing {:?}", brand);
        }
    }

    #[test]
    fn split_annexb_handles_3_and_4_byte_start_codes() {
        let es = [
            0, 0, 0, 1, 0x67, 0xAA, 0xBB, // 4 字节起始码
            0, 0, 1, 0x68, 0xCC, // 3 字节起始码
            0, 0, 0, 1, 0x65, 0xDD, 0, 0, // 尾部零填充要被裁掉
        ];
        let nals = split_annexb(&es);
        assert_eq!(nals.len(), 3);
        assert_eq!(nals[0], [0x67, 0xAA, 0xBB]);
        assert_eq!(nals[1], [0x68, 0xCC]);
        assert_eq!(nals[2], [0x65, 0xDD]);
        assert!(split_annexb(&[1, 2, 3]).is_empty());
    }

    #[test]
    fn rle_merges_consecutive_equal_values() {
        let pairs = [(1, 3000i64), (1, 3000), (1, 6000), (2, 3000)];
        assert_eq!(rle(&pairs), vec![(2, 3000), (1, 6000), (2, 3000)]);
        assert!(rle(&[]).is_empty());
    }

    #[test]
    fn asc_and_adts_samplerate() {
        // AAC-LC(2)、48 kHz 索引 3、立体声 → 经典 0x11 0x90 0x00…
        assert_eq!(build_asc(2, 3, 2), vec![0x11, 0x90, 0, 0, 0]);
        assert_eq!(adts_sr(3), Some(48000));
        assert_eq!(adts_sr(12), Some(7350));
        assert_eq!(adts_sr(13), None);
    }

    // ---- 合成 TS → MP4 端到端（守住 mdat largesize 偏移那类写盘 bug）----

    fn ts_pkt(pid: u16, pusi: bool, payload: &[u8]) -> Vec<u8> {
        assert!(payload.len() <= 184);
        let mut p = vec![0xFFu8; 188];
        p[0] = 0x47;
        p[1] = (if pusi { 0x40 } else { 0 }) | ((pid >> 8) as u8 & 0x1F);
        p[2] = pid as u8;
        p[3] = 0x10;
        p[4..4 + payload.len()].copy_from_slice(payload);
        p
    }

    fn pat() -> Vec<u8> {
        let mut sec = vec![0x00, 0xB0, 0x0D, 0x00, 0x01, 0xC1, 0x00, 0x00];
        sec.extend_from_slice(&[0x00, 0x01, 0xE1, 0x00]); // program 1 → PMT PID 0x100
        sec.extend_from_slice(&[0xFF, 0xFF, 0xFF, 0xFF]); // CRC（解析端不校验）
        let mut pl = vec![0x00];
        pl.extend_from_slice(&sec);
        ts_pkt(0, true, &pl)
    }

    fn pmt() -> Vec<u8> {
        let mut sec = vec![0x02, 0xB0, 0x17, 0x00, 0x01, 0xC1, 0x00, 0x00];
        sec.extend_from_slice(&[0xE1, 0x01]); // PCR_PID = 0x101
        sec.extend_from_slice(&[0xF0, 0x00]); // program_info_length
        sec.extend_from_slice(&[0x1B, 0xE1, 0x01, 0xF0, 0x00]); // H.264 @ 0x101
        sec.extend_from_slice(&[0x0F, 0xE1, 0x02, 0xF0, 0x00]); // AAC @ 0x102
        sec.extend_from_slice(&[0xFF, 0xFF, 0xFF, 0xFF]);
        let mut pl = vec![0x00];
        pl.extend_from_slice(&sec);
        ts_pkt(0x100, true, &pl)
    }

    fn pes(stream_id: u8, pts: u64, es: &[u8]) -> Vec<u8> {
        let p = pts & 0x1_FFFF_FFFF;
        let mut v = vec![
            0x00, 0x00, 0x01, stream_id, 0x00, 0x00, 0x80, 0x80, 0x05, // 仅 PTS
            0x20 | (((p >> 30) & 0x07) as u8) << 1 | 1,
            (p >> 22) as u8,
            (((p >> 15) & 0x7F) as u8) << 1 | 1,
            (p >> 7) as u8,
            ((p & 0x7F) as u8) << 1 | 1,
        ];
        v.extend_from_slice(es);
        let len = v.len() - 6;
        v[4] = (len >> 8) as u8;
        v[5] = len as u8;
        v
    }

    fn adts_frame(profile: u8, sr_idx: u8, ch: u16, raw: &[u8]) -> Vec<u8> {
        let flen = 7 + raw.len();
        assert!(flen < 8192 && raw.len() <= 177);
        let mut v = vec![
            0xFF,
            0xF1,
            (profile << 6) | (sr_idx << 2) | ((ch >> 2) as u8 & 0x01),
            (((ch & 0x03) as u8) << 6) | ((flen >> 11) as u8 & 0x03),
            ((flen >> 3) & 0xFF) as u8,
            (((flen & 0x07) << 5) as u8) | 0x1F,
            0xFC,
        ];
        v.extend_from_slice(raw);
        v
    }

    fn tmp_path(tag: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("nemo-remux-ut-{}-{}.tmp", std::process::id(), tag))
    }

    #[test]
    fn synthetic_ts_remuxes_to_parseable_mp4() {
        // 两帧视频（IDR + P）+ 两帧 AAC，手工拼成最小 TS
        let mut idr = Vec::new();
        idr.extend_from_slice(&[0, 0, 0, 1]);
        idr.extend_from_slice(&unhex(SPS_HEX));
        idr.extend_from_slice(&[0, 0, 0, 1]);
        idr.extend_from_slice(&unhex(PPS_HEX));
        idr.extend_from_slice(&[0, 0, 0, 1, 0x65, 0x88, 0x84, 0x21, 0xA0, 0x10, 0x30]);
        let pframe: Vec<u8> = vec![0, 0, 0, 1, 0x41, 0x9A, 0x24, 0x6C, 0x55, 0x00];
        let af1 = adts_frame(1, 3, 2, &[0x21; 24]);
        let af2 = adts_frame(1, 3, 2, &[0x22; 24]);

        let mut ts = Vec::new();
        ts.extend_from_slice(&pat());
        ts.extend_from_slice(&pmt());
        ts.extend_from_slice(&ts_pkt(0x101, true, &pes(0xE0, 0, &idr)));
        ts.extend_from_slice(&ts_pkt(0x102, true, &pes(0xC0, 0, &af1)));
        ts.extend_from_slice(&ts_pkt(0x101, true, &pes(0xE0, 3600, &pframe)));
        ts.extend_from_slice(&ts_pkt(0x102, true, &pes(0xC0, 1920, &af2)));

        let ts_path = tmp_path("in.ts");
        let mp4_path = tmp_path("out.mp4");
        std::fs::write(&ts_path, &ts).unwrap();

        let logs: std::cell::RefCell<Vec<String>> = std::cell::RefCell::new(Vec::new());
        let r = to_mp4(&ts_path, &mp4_path, &|s| logs.borrow_mut().push(s.to_string()));
        let logs = logs.into_inner();
        let _ = std::fs::remove_file(&ts_path);
        assert_eq!(r.as_deref(), Ok("passthrough"), "{:?} / {:?}", r, logs);
        assert!(logs.iter().any(|l| l.contains("视频 2 帧（H.264 0x64/0x00/0x1e，1 关键帧）")), "{:?}", logs);
        assert!(logs.iter().any(|l| l.contains("2 帧 AAC")), "{:?}", logs);

        let d = std::fs::read(&mp4_path).unwrap();
        let _ = std::fs::remove_file(&mp4_path);
        let be32 = |o: usize| u32::from_be_bytes([d[o], d[o + 1], d[o + 2], d[o + 3]]);
        let be64 = |o: usize| {
            let mut b = [0u8; 8];
            b.copy_from_slice(&d[o..o + 8]);
            u64::from_be_bytes(b)
        };
        // 文件头：ftyp 完好（第一版 bug 会把品牌覆盖成长度值）
        assert_eq!(be32(0), 32);
        assert_eq!(&d[4..8], b"ftyp");
        assert_eq!(&d[8..12], b"isom");
        assert_eq!(&d[12..16], 0x200u32.to_be_bytes());
        assert_eq!(&d[16..20], b"isom");
        assert_eq!(&d[28..32], b"mp41");
        // mdat：size=1 + 64 位 largesize 位于 0x20+8，值 = 整个 mdat 盒长度，后面紧跟 moov
        let mdat = 32usize;
        assert_eq!(be32(mdat), 1);
        assert_eq!(&d[mdat + 4..mdat + 8], b"mdat");
        let large = be64(mdat + 8);
        let moov = mdat + large as usize;
        assert!(large > 16, "mdat largesize 不能是占位 0：{large}");
        assert_eq!(&d[moov + 4..moov + 8], b"moov");
        assert_eq!(moov as u64 + be32(moov) as u64, d.len() as u64, "moov 必须恰好到文件尾");
        let moov_bytes = &d[moov..];
        assert!(moov_bytes.windows(4).any(|w| w == b"avc1"), "moov 缺视频轨");
        assert!(moov_bytes.windows(4).any(|w| w == b"mp4a"), "moov 缺音频轨");
        // 样本数：stsz 里有 2 条视频 + 2 条音频
        assert_eq!(moov_bytes.windows(4).filter(|w| *w == b"stsz").count(), 2);
    }

    #[test]
    fn hevc_ts_is_rejected_and_leaves_no_mp4() {
        // PMT 只声明 HEVC（0x24）：fail-closed，返回 Err 且不留下半截 mp4
        let mut sec = vec![0x02, 0xB0, 0x12, 0x00, 0x01, 0xC1, 0x00, 0x00];
        sec.extend_from_slice(&[0xE1, 0x01, 0xF0, 0x00]);
        sec.extend_from_slice(&[0x24, 0xE1, 0x01, 0xF0, 0x00]);
        sec.extend_from_slice(&[0xFF, 0xFF, 0xFF, 0xFF]);
        let mut pl = vec![0x00];
        pl.extend_from_slice(&sec);
        let mut ts = Vec::new();
        ts.extend_from_slice(&pat());
        ts.extend_from_slice(&ts_pkt(0x100, true, &pl));
        ts.extend_from_slice(&ts_pkt(0x101, true, &pes(0xE0, 0, &[0, 0, 0, 1, 0x40, 0x01, 0x0C, 0x01])));

        let ts_path = tmp_path("hevc.ts");
        let mp4_path = tmp_path("hevc.mp4");
        std::fs::write(&ts_path, &ts).unwrap();
        let r = to_mp4(&ts_path, &mp4_path, &|_| {});
        let _ = std::fs::remove_file(&ts_path);
        assert!(r.is_err(), "HEVC 应被拒绝：{:?}", r);
        assert!(!mp4_path.exists(), "失败时不应留下 mp4");
    }
}
