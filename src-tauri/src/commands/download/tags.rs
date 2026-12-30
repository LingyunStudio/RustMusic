//! 下载音频文件的元数据、内嵌封面与内嵌歌词标签写入。


/// 给下载的音频写标签（标题/艺术家/专辑/封面/歌词）
pub(super) fn write_tags(
    path: &std::path::Path,
    title: &str,
    artist: &str,
    album: &str,
    raw_cover: &str,
    cover_url: &str,
    lyrics: Option<&str>,
) {
    let _ = (|| -> Result<(), String> {
        use lofty::prelude::*;
        let mut tagged = crate::library::read_from_path(path).map_err(|e| e.to_string())?;
        let tag_type = tagged.file_type().primary_tag_type();
        {
            let tag = match tagged.primary_tag_mut() {
                Some(t) => t,
                None => {
                    tagged.insert_tag(lofty::tag::Tag::new(tag_type));
                    tagged
                        .primary_tag_mut()
                        .ok_or(crate::i18n::pick("无主标签", "Missing primary tag"))?
                }
            };
            tag.insert_text(lofty::tag::ItemKey::TrackTitle, title.to_string());
            if !artist.is_empty() {
                tag.insert_text(lofty::tag::ItemKey::TrackArtist, artist.to_string());
            }
            if !album.is_empty() {
                tag.insert_text(lofty::tag::ItemKey::AlbumTitle, album.to_string());
            }
            if let Some(lrc) = lyrics.filter(|l| !l.trim().is_empty()) {
                tag.insert_text(lofty::tag::ItemKey::Lyrics, lrc.to_string());
            }
            if !cover_url.is_empty() {
                if let Ok(data) = crate::cover::fetch_remote_cover_bytes(
                    raw_cover,
                    cover_url,
                    8 * 1024 * 1024,
                    "Mozilla/5.0",
                ) {
                    if let Ok(img) = image::load_from_memory(&data) {
                        let format = image::guess_format(&data).map_err(|e| e.to_string())?;
                        // MP4/M4A 等容器仅支持 JPEG/PNG/GIF/BMP，WebP 等格式先转为 JPEG 防止 lofty 保存整条中止
                        let (pic_bytes, mime) = match format {
                            image::ImageFormat::Jpeg => (data, lofty::picture::MimeType::Jpeg),
                            image::ImageFormat::Png => (data, lofty::picture::MimeType::Png),
                            image::ImageFormat::Gif => (data, lofty::picture::MimeType::Gif),
                            image::ImageFormat::Bmp => (data, lofty::picture::MimeType::Bmp),
                            _ => {
                                let mut jpg = std::io::Cursor::new(Vec::new());
                                if img
                                    .into_rgb8()
                                    .write_to(&mut jpg, image::ImageFormat::Jpeg)
                                    .is_ok()
                                {
                                    (jpg.into_inner(), lofty::picture::MimeType::Jpeg)
                                } else {
                                    (Vec::new(), lofty::picture::MimeType::Jpeg)
                                }
                            }
                        };
                        if !pic_bytes.is_empty() {
                            tag.remove_picture_type(lofty::picture::PictureType::CoverFront);
                            let pic = lofty::picture::Picture::new_unchecked(
                                lofty::picture::PictureType::CoverFront,
                                Some(mime),
                                None,
                                pic_bytes,
                            );
                            tag.push_picture(pic);
                        }
                    }
                }
            }
        }
        let mut file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
            .map_err(|e| e.to_string())?;
        tagged
            .save_to(&mut file, lofty::config::WriteOptions::default())
            .map_err(|e| e.to_string())?;
        Ok(())
    })();
}
