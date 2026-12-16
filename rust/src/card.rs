//! ID card PDF: 54 x 85.6 mm, portrait, built with printpdf. Photo and QR code side by side.

use crate::model::Staff;
use anyhow::{anyhow, Context, Result};
use printpdf::*;

const LOGO_PNG: &[u8] = include_bytes!("../assets/amdg-logo.png");

// Brand colour (placeholder navy). Replace with the official colour.
const BRAND: (f32, f32, f32) = (0.12, 0.23, 0.37);

const W_MM: f32 = 54.0;
const H_MM: f32 = 85.6;
const PHOTO_W: f32 = 24.0;
const PHOTO_H: f32 = 32.0; // 3:4 with PHOTO_W
const QR_MM: f32 = 16.0;

/// Rough centring: Helvetica averages about 0.55 em per character.
fn text_width_mm(text: &str, size_pt: f32) -> f32 {
    text.chars().count() as f32 * size_pt * 0.55 * 25.4 / 72.0
}

fn centred_x(text: &str, size_pt: f32) -> f32 {
    ((W_MM - text_width_mm(text, size_pt)) / 2.0).max(2.0)
}

/// Places an image so it is `target_w` x `target_h` mm, with its bottom-left at (x, y).
fn place_image(
    layer: &PdfLayerReference,
    img: printpdf::image_crate::DynamicImage,
    x: f32,
    y: f32,
    target_w: f32,
    target_h: f32,
) {
    const DPI: f32 = 300.0;
    let natural_w = img.width() as f32 / DPI * 25.4;
    let natural_h = img.height() as f32 / DPI * 25.4;
    let image = Image::from_dynamic_image(&img);
    image.add_to_layer(
        layer.clone(),
        ImageTransform {
            translate_x: Some(Mm(x)),
            translate_y: Some(Mm(y)),
            scale_x: Some(target_w / natural_w),
            scale_y: Some(target_h / natural_h),
            dpi: Some(DPI),
            ..Default::default()
        },
    );
}

/// Converts an uploaded JPG/PNG to a 3:4 portrait JPEG (at most 300 x 400 px), for storage and the card.
/// The largest 3:4 area is cut out of the photo, centred sideways and nearer the top so faces stay in frame.
pub fn normalize_photo(raw: &[u8]) -> Result<Vec<u8>> {
    use printpdf::image_crate::{imageops::FilterType, load_from_memory, ImageOutputFormat};
    let img = load_from_memory(raw).context("not an image")?;
    let (w, h) = (img.width(), img.height());
    if w < 3 || h < 4 {
        return Err(anyhow!("image too small"));
    }
    let (cw, ch) = if w * 4 >= h * 3 { (h * 3 / 4, h) } else { (w, w * 4 / 3) };
    let cropped = img.crop_imm((w - cw) / 2, (h - ch) / 4, cw, ch);
    let small = if cw > 300 { cropped.resize_exact(300, 400, FilterType::Lanczos3) } else { cropped };
    let mut out = std::io::Cursor::new(Vec::new());
    small.write_to(&mut out, ImageOutputFormat::Jpeg(85)).context("JPEG encode")?;
    Ok(out.into_inner())
}

/// QR code as a bitmap: black modules on white, with a 4-module quiet zone.
fn qr_bitmap(data: &str) -> Result<printpdf::image_crate::DynamicImage> {
    use printpdf::image_crate::{DynamicImage, ImageBuffer, Rgb};
    use qrcode::{types::Color, QrCode};
    let code = QrCode::new(data.as_bytes()).map_err(|e| anyhow!("QR code: {e:?}"))?;
    let n = code.width() as i64;
    let colors = code.to_colors();
    const SCALE: u32 = 8;
    const QUIET: i64 = 4;
    let px = ((n + 2 * QUIET) as u32) * SCALE;
    let img = ImageBuffer::from_fn(px, px, |x, y| {
        let mx = (x / SCALE) as i64 - QUIET;
        let my = (y / SCALE) as i64 - QUIET;
        let dark = mx >= 0 && my >= 0 && mx < n && my < n && colors[(my * n + mx) as usize] == Color::Dark;
        if dark {
            Rgb([0, 0, 0])
        } else {
            Rgb([255, 255, 255])
        }
    });
    Ok(DynamicImage::ImageRgb8(img))
}

pub fn build(staff: &Staff, photo_jpeg: Option<&[u8]>, verify_url: &str) -> Result<Vec<u8>> {
    let (doc, page, layer_id) = PdfDocument::new("AMDG ID Card", Mm(W_MM), Mm(H_MM), "Card");
    let layer = doc.get_page(page).get_layer(layer_id);
    let bold = doc.add_builtin_font(BuiltinFont::HelveticaBold)?;
    let regular = doc.add_builtin_font(BuiltinFont::Helvetica)?;
    let navy = Color::Rgb(Rgb::new(BRAND.0, BRAND.1, BRAND.2, None));
    let ink = Color::Rgb(Rgb::new(0.15, 0.15, 0.15, None));

    let text = |t: &str, y_mm: f32, size: f32, font: &IndirectFontRef, color: &Color| {
        layer.set_fill_color(color.clone());
        layer.use_text(t, size, Mm(centred_x(t, size)), Mm(y_mm), font);
    };

    // Logo at the top
    let logo = printpdf::image_crate::load_from_memory(LOGO_PNG).context("logo decode")?;
    let logo_w = 26.0;
    let logo_h = logo_w * logo.height() as f32 / logo.width() as f32;
    let mut y = H_MM - 4.0 - logo_h;
    place_image(&layer, logo, (W_MM - logo_w) / 2.0, y, logo_w, logo_h);

    y -= 3.0;
    text("Staff & Intern ID Card", y, 6.5, &regular, &ink);
    y -= 2.0;

    // Row: photo on the left, verification QR code on the right (centred if there is no photo)
    y -= PHOTO_H;
    let row_bottom = y;
    let qr_x = match photo_jpeg {
        Some(bytes) => {
            let photo = printpdf::image_crate::load_from_memory(bytes).context("photo decode")?;
            place_image(&layer, photo, 5.0, row_bottom, PHOTO_W, PHOTO_H);
            32.0
        }
        None => (W_MM - QR_MM) / 2.0,
    };
    place_image(&layer, qr_bitmap(verify_url)?, qr_x, row_bottom + 4.0, QR_MM, QR_MM);
    let caption = "Scan to verify";
    let cap_size = 4.5;
    let cap_x = qr_x + (QR_MM - text_width_mm(caption, cap_size)) / 2.0;
    layer.set_fill_color(ink.clone());
    layer.use_text(caption, cap_size, Mm(cap_x.max(0.5)), Mm(row_bottom + 1.0), &regular);

    y -= 3.0;
    y -= 4.0;
    text(&staff.name, y, 11.0, &bold, &ink);
    y -= 3.5;
    let pos = if staff.role.is_empty() {
        staff.position.clone()
    } else {
        format!("{} · {}", staff.position, staff.role)
    };
    text(&pos, y, 8.0, &regular, &ink);
    y -= 3.0;
    text(&staff.department, y, 8.0, &regular, &ink);
    y -= 3.5;
    text(&format!("ID: {}", staff.id), y, 8.5, &bold, &navy);
    y -= 3.0;
    text(&format!("Joined: {}", staff.join_date), y, 7.0, &regular, &ink);

    let mut buf: Vec<u8> = Vec::new();
    doc.save(&mut std::io::BufWriter::new(&mut buf)).context("PDF save")?;
    Ok(buf)
}
