# Admin App

## Overview

The admin app (`admin-app/`) is a React SPA (Vite + TypeScript) for managing products, QR templates, categories, orders, vouchers, and customer feedback.

## Directory Structure

```
admin-app/src/
├── pages/
│   ├── ProductItemsPage.tsx   # Product CRUD (shared by all product types)
│   ├── FulfillmentPage.tsx    # Paid product + QR keychain fulfillment workflow
│   ├── ThiepPage.tsx          # type=thiep
│   ├── KhungAnhPage.tsx       # type=khung_anh
│   ├── InAnhPage.tsx          # type=in_anh
│   ├── ScrapbookPage.tsx      # type=so_scrapbook
│   ├── SetQuaTangPage.tsx     # type=set-qua-tang
│   ├── KhacPage.tsx           # type=khac
│   ├── ProductsPage.tsx       # QR templates management
│   ├── CategoriesPage.tsx     # Product categories
│   ├── TestimonialsPage.tsx   # Customer feedback (screenshots from external platforms)
│   ├── BannersPage.tsx        # Homepage hero banner slides
│   └── LoginPage.tsx          # JWT auth
├── services/
│   └── api.ts                 # Axios client + JWT interceptors
├── types/
│   └── index.ts               # TypeScript interfaces
└── contexts/
    └── AuthContext.tsx        # Auth state
```

## Authentication

- JWT token stored in `localStorage.admin_token`
- All admin API calls attach `Authorization: Bearer {token}`
- 401 response → redirect to login
- Staff accounts, roles, and page permissions: see `docs/admin-roles.md`

## Product Types

| Page | type value |
|------|-----------|
| Thiep | `thiep` |
| Khung Anh | `khung_anh` |
| In Anh | `in_anh` |
| Scrapbook | `so_scrapbook` |
| Set Qua Tang | `set-qua-tang` |
| Khac | `khac` |

All types share `ProductItemsPage.tsx` with a `type` prop. The `products.type`
column is `VARCHAR(20)` with no CHECK constraint, so adding a new product
category only requires (1) a new admin wrapper page + sidebar entry, (2) a new
public-facing page on the storefront, and (3) updating `ProductItemsPage`'s
`type` union + `PAGE_TITLE` map.

Product names are editable in create and edit. Creating a product still reserves
a draft after "Kiểm tra"; renaming on edit only runs the uniqueness check
(`POST /api/admin/products/check-name` with optional `excludeId`) and the update
handler rejects a name already used by another non-draft product of the same
type.

Admin image previews use `admin-app/src/utils/assetUrl.ts` to render S3-backed
assets through the CDN when configured. The underlying admin API values remain
raw S3 URLs for edit/delete flows.

> Note: `/qr-yeu-thuong` on the storefront is **not** a product category. It
> is the listing of QR-website templates (`templates` table — Galaxy, Love
> Letter, etc.) and is managed under the `🔳 QR Templates` sidebar entry.

## Product Fields

```typescript
{
  name: string;
  description?: string;
  price: number;
  images: string[];           // array of S3 URLs (JSONB in DB)
  thumbnail_url?: string | null; // explicit product card thumbnail; falls back to images[0]
  type: string;
  is_active: boolean;
  is_best_seller: boolean;
  watermark_enabled: boolean;
  tiktok_url?: string;
  instagram_url?: string;
  category_ids?: number[];
  discount_price?: number;
  discount_from?: string;     // ISO timestamp
  discount_to?: string;       // ISO timestamp
  max_upload_images: number;  // per-product customer upload limit, default 15
  sort_order: number;         // catalog order on that product's type page; lower first
}
```

When a product has variants at different prices, `price` is stored as the lowest effective variant price (sort and price filters use that). The product page and every storefront card (type pages, category, search, related products) show the range from lowest to highest effective variant price, for example `125.000đ - 300.000đ`. List responses include `variant_prices` for that range; a single price is shown when every variant costs the same.

`max_upload_images` no longer gates an in-app checkout upload — checkout has
no file picker (see `docs/product-orders-fulfillment.md`). It's shown to the
customer as the max number of photos to send via Zalo after ordering, and
still caps `image_urls` server-side in `CreateProductOrder` for any caller
that does submit them. The admin product form defaults it to `15`; checkout
also refreshes product metadata by ID so existing cart items pick up changes.

## Image Upload Flow

### Edit (existing product)
1. User selects new files → local preview via object URL
2. On save: upload pending files via `POST /api/upload?prefix=products/{type}/product-{id}`
3. Optional thumbnail upload uses `POST /api/upload?prefix=products/{type}/product-{id}/thumbnail`
4. Combine saved URLs + new uploaded URLs
5. `PUT /api/admin/products/:id` with all URLs and optional `thumbnail_url`

### Create (new product) — current pattern
1. `POST /api/admin/products` with `is_active: false`, no images → get `id`
2. Upload files via `POST /api/upload?prefix=products/{type}/product-{id}`
3. Optional thumbnail upload uses the same product ID under `products/{type}/product-{id}/thumbnail`
4. `PUT /api/admin/products/:id` with `is_active: true` + image URLs and optional `thumbnail_url`
5. Rollback: delete product if upload fails

### Gallery reorder
Gallery order is the `images` array order. In the product form, drag thumbnails to reorder, then save. `PUT /api/admin/products/:id` stores that array as-is. The storefront gallery and the fallback thumbnail (`images[0]` when `thumbnail_url` is empty) follow it.

### Catalog order
Each product type page (Thiệp, Khung Ảnh, …) lists products by `products.sort_order` ascending, then `id`. Editing, hiding, or toggling a product does not change that order. On the admin product page, ↑ / ↓ swaps a product with its neighbour and saves immediately via `PATCH /api/admin/products/reorder` (`{ id, direction: "up" | "down" }`). The caller needs that type's `update` permission. The move works across pages. New products are inserted at the front. Existing rows were backfilled from the old `updated_at DESC` order.

The storefront default sort is this order (labeled **Mặc định**). **Mới nhất** orders by `created_at DESC`. Category, search, and related-product lists do not pass `type`, so they still order by `updated_at DESC`.

### Planned improvement — S3-first (Option 1: temp folder)
- Generate a `temp-{uuid}` key client-side before product exists
- Upload images to `products/{type}/temp-{uuid}/`
- Create product with those URLs already set
- No DB orphan risk, no rollback needed
- Folder name won't be `product-{id}` but URLs are what matter

## API Endpoints (Admin)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/admin/products?type=&page=&limit=` | List products, ordered by `sort_order ASC, id ASC` |
| PATCH | `/api/admin/products/reorder` | Move one product up or down in its type-page order. Body `{ id, direction }` where direction is `up` or `down` |
| GET | `/api/admin/products/:id` | Get product |
| POST | `/api/admin/products` | Create product |
| PUT | `/api/admin/products/:id` | Update product |
| DELETE | `/api/admin/products/:id` | Delete product |
| GET | `/api/admin/product-categories?type=` | List categories (includes inactive ones — admin needs to see and re-enable them). Omit `type` for every category (typed + common), ordered by name. |
| POST | `/api/admin/product-categories` | Create category. Body `{ name, type? }` — omitting `type` creates a category common to all product types. Defaults to `is_active = true`, `image_url = NULL`. |
| PUT | `/api/admin/product-categories/:id` | Partial update, body `{ name?, image_url?, is_active? }` (`type`/scope not editable). Replacing `image_url` purges the previous S3 image; setting it to `""` clears it (and purges). |
| DELETE | `/api/admin/product-categories/:id` | Delete category (also removes the S3 image, best-effort) |
| GET | `/api/admin/testimonials` | List all testimonials |
| POST | `/api/admin/testimonials` | Create testimonial (single) |
| POST | `/api/admin/testimonials/bulk` | Create many from `image_urls[]` (used after bulk upload) |
| PUT | `/api/admin/testimonials/:id` | Update testimonial |
| PATCH | `/api/admin/testimonials/reorder` | Bulk update `sort_order` for `[{id, sort_order}]` |
| DELETE | `/api/admin/testimonials/:id` | Delete testimonial (also removes the S3 image) |
| GET | `/api/admin/banners` | List all banners (admin) |
| POST | `/api/admin/banners` | Create banner (`image_url`, `link_url?`, `alt_text?`, `is_active?`) |
| PUT | `/api/admin/banners/:id` | Update banner; replaced image is purged from S3 |
| PATCH | `/api/admin/banners/reorder` | Bulk-update `sort_order` for `[{id, sort_order}]` |
| DELETE | `/api/admin/banners/:id` | Delete banner (also removes the S3 image) |
| DELETE | `/api/admin/uploads` | Body `{ urls: string[] }` — orphan-cleanup for cancelled/replaced uploads |
| POST | `/api/upload?prefix=templates/{template_type}` | Upload QR template thumbnails to S3 |
| POST | `/api/upload?prefix=products/{folder}` | Upload images to S3 |
| POST | `/api/upload?prefix=testimonials` | Upload testimonial screenshots to S3 |
| POST | `/api/upload?prefix=banners` | Upload banner images to S3 |
| POST | `/api/upload?prefix=categories` | Upload a category cover image to S3 |
| GET | `/api/admin/product-orders/fulfillment?fulfillment_status=` | Paid product + QR keychain fulfillment board |
| PATCH | `/api/admin/product-orders/:id/items` | Admin edits product order images/notes and customer phone/address |
| GET | `/api/admin/orders/search?code=` | Admin searches paid fulfillment orders by invoice/QR code, customer name, or phone |
| PATCH | `/api/admin/orders/:id/status` | Set QR `payment_status` / `keychain_delivery_status`. Marking paid uses the same SePay webhook activation (cancel siblings, upsert `qr_codes`, `MigrateQRUploads`). 409 if that QR name is already paid on another order |
| DELETE | `/api/admin/qr-names/:qrName` | Release a QR name for reuse — deletes the `qr_codes` row and the name's S3 objects, stamps `qr_name_released_at` on its orders |

Fulfillment shipping step requires only the SPX `tracking_code` when moving
product or QR-keychain orders to `shipped`. `shipping_carrier` is auto-set to
`SPX` by the backend.

## QR Order Filters

`QrOrdersPage.tsx` lists `GET /api/admin/orders`. Dropdown filters combine with AND:

| Query | Values | Matches |
|-------|--------|---------|
| `qr_name` | free text, max 100 characters | QR name, case-insensitive partial match |
| `audio` | `music`, `voice`, `both`, `music_only`, `voice_only`, `none` | Background music and/or voice recording. "Has music" / "has voice" include orders that have both. A match is the add-on flag (`music_added`, `voice_recording_added`) or a non-empty `template_data` URL (`musicUrl`, `voiceRecordingUrl`). |
| `keychain` | `yes`, `no` | Whether the order includes the QR keychain |
| `payment_status` | `pending`, `paid`, `failed`, `refunded`, `cancelled` | Payment state |
| `keychain_delivery_status` | delivery status string | Keychain fulfillment state |

Each row includes `has_music` and `has_voice` so the table badges match the filter. Admin responses stay on raw S3 URLs.

The detail modal also shows the price parts stored on the order: voice (`voice_recording_price`), tip (`tip_amount`), keychain, and voucher discount. Music is shown as included or not; the music fee itself is not snapshotted on the order. `template_price` is the template's current catalog price. `music_volume` is the saved background mix (`template_data.musicVolume`). When that value is missing, the modal shows the playback fallback: 4% if the order also has a voice recording, otherwise 100%.

`PATCH /api/admin/qr-names/:qrName/volume` with `{ "musicVolume": 0.04 }` sets that QR's background volume (0–1, stored to the nearest 1%). It updates `qr_codes.template_data` for the live page and every unreleased order of that name that has music. Voice stays at full volume. A released name returns 409. A QR without music returns 400.

## Releasing A QR Name

`QrOrdersPage.tsx` has a 🗑 button per row (and in the detail modal) that frees a
QR name so another customer can buy it. It opens a confirm dialog that requires
typing the QR name, then calls `DELETE /api/admin/qr-names/:qrName`
(`ReleaseQRName` in `backend-golang/internal/handlers/admin/qr_names.go`).

The handler takes the same advisory lock as payment activation, then:

1. Stamps `orders.qr_name_released_at = NOW()` and clears `qr_code_id` for every
   order still holding the name.
2. Deletes the `qr_codes` row — the UNIQUE constraint behind availability checks.
3. Clears the 5-minute in-memory reservation so the name is instantly bookable.
4. Deletes every S3 object under `uploads/{qrName}/` and `uploads/temp/{qrName}/`
   via `config.DeleteS3Prefix`.

Orders are **kept** for accounting; they just no longer own the name. Released
orders are skipped by the paid-conflict check, sibling cancellation, and the
public `GET /api/payments/qr/:qrName` lookup, and can never be marked paid again
(409 with a Vietnamese message). Rows whose name was released show an
"Đã thu hồi tên" badge.

Effects the admin should expect: `{qrName}.inanhxink.com` stops resolving and the
customer's uploaded photos, music, and voice recording are permanently gone.

## Page Visibility And Order

`ConfigPage.tsx` manages storefront page visibility and menu ordering through
metadata keys:

- `page_order_tracking`: toggles the customer order lookup page.
- `page_tao_ma_qr`: toggles the customer QR download page (`/tao-ma-qr`).
- `page_danh_gia`: toggles the storefront feedback/reviews page.
- `page_order`: JSON array of page flag keys that controls storefront nav order
  after `Trang chủ`.

`ConfigPage.tsx` also manages product checkout payment/shipping settings:

- `product_purchase_enabled`: one toggle for both storefront purchase buttons
  (“Mua ngay” and “Thêm vào giỏ hàng”) on the product detail page. Anything
  other than `false` counts as enabled (default `true`, seeded by
  `V78__product_purchase_enabled.sql`). When `false`, `ProductDetailPage.tsx`
  hides both buttons. The product page, cart icon, and checkout stay available.

- `product_shipping_fee`: fixed shipping fee in VND, applied to Ship COD orders
  and to bank-transfer orders below the free-shipping threshold.
- `product_shipping_fee_threshold`: product subtotal required for bank-transfer
  orders to get free shipping. Default is `149000`; `0` means bank-transfer
  orders always get free shipping.
- `product_cod_fee_percent`: COD deposit percent calculated from the COD order
  total, including shipping. Values `1`-`99` enable COD; `100` hides COD from
  checkout.

The current default shipping fee is `30000`; set it to `0` for free shipping on
all product orders.

It also manages `voice_recording_price`, the optional QR voice-message add-on
price in VND. The default is `10000`; `0` makes the add-on free. The Go backend
reads this metadata value when the QR order is created and stores the charged
price on the order, so changing the setting does not alter existing orders.

The "🎁 Phụ phí tuỳ chọn" card holds the QR add-on settings:

- `music_enabled`: toggle that hides the TikTok music section on the QR order
  form when set to `false` (default: visible).
- `keychain_enabled`: toggle for the "Mua móc khóa quét QR" option on the order
  form. Anything other than `false` counts as enabled (default `true`, seeded by
  `V65__keychain_enabled_flag.sql`). When `false`, `OrderPage.tsx` hides the
  checkbox and `CreateOrder` in `backend-golang/internal/handlers/orders.go`
  forces `keychainPurchased` to false, so a crafted request cannot add the
  keychain or its price. Existing paid keychain orders are unaffected and still
  show on the fulfillment board.
- `keychain_price` / `music_price`: add-on surcharges in VND. `keychain_price` is
  ignored while `keychain_enabled` is `false`.
- `default_music_volume`: background-music percent used when a new QR order has
  both music and a voice recording and the customer has not chosen a volume.
  Integer `0`–`100`. The seeded default is `4`. Music-only orders stay at 100%.
  Changing it does not rewrite volumes already stored on existing orders.

## S3 Folder Structure (Products)

```
s3://inanhxink-prod/products/
├── thiep/product-{id}/
├── khung_anh/product-{id}/
├── in_anh/product-{id}/
├── so_scrapbook/product-{id}/
├── khac/product-{id}/
└── set-qua-tang/product-{id}/
```

Product catalog image naming: `{timestamp}-{randomString}.webp` (converted to WebP 90%).

Product-order customer uploads are different: files under `product-orders/` keep
the original format and bytes for print quality. See
`docs/product-orders-fulfillment.md`.

## Image Processing

- Product catalog uploads are converted to **WebP** (90% quality)
- Product-order customer uploads under `product-orders/` keep the original file
  bytes and format for printing
- Optional watermark (`watermark=true` query param):
  - File: `backend/public/watermark.png` for Node.js backend and `backend-golang/public/watermark.png` for Go backend
  - Position: bottom-right, 30% of image width, 3% margin

## Feedback (Testimonials)

`TestimonialsPage.tsx` — manages customer review screenshots imported from external platforms (TikTok, Shopee, Facebook, Instagram, Lazada, Other).

- **Bulk upload**: single button uploads multiple screenshots, creates one `testimonials` row per file with default metadata (`platform = 'other'`, sequential `sort_order`).
- **Edit**: per-row modal — replace image, set platform, reviewer name, caption, featured flag.
- **Reorder**: `↑ / ↓` buttons swap `sort_order` with neighbour; persisted via `PATCH /reorder`.
- **Featured (`⭐`)**: surfaces the row first on the public `/danh-gia` page.
- **Public side**: see `docs/feedback-feature.md` for the full feature (DB schema, public page, S3 layout).

## Categories

`CategoriesPage.tsx` — manages `product_categories`, shared by the storefront's
category rail and cross-type category grid.

- **Create modal**: name only — no type picker. Every new category is common
  to all product types (`type = NULL`). Legacy categories created before this
  change keep whatever single type they already had.
- **Rename**: per-row "Sửa tên" action opens the same modal and calls
  `PUT { name }`. Category scope/type remains locked after creation.
- **Table**: "Phạm vi" (scope) column reads **"Chung"** (common) for
  `type == null`, otherwise the legacy per-type Vietnamese label.
- **Cover image (`Ảnh` column)**: admin-uploaded, per-row circular thumbnail +
  inline "Tải ảnh"/"Thay ảnh" button (hidden file input, no modal). Uploads via
  `POST /api/upload?prefix=categories`, then `PUT { image_url }`. When unset,
  the public storefront falls back to auto-deriving the cover from the
  category's best-selling active product, same as before this change.
- **Visibility (`Hiển thị` column)**: shared `.cfg-toggle` pill switch (from
  `Layout.css`, same component `ConfigPage.tsx` uses) calls `PUT { is_active }`
  directly, no confirmation. Inactive categories stay listed/editable in the
  admin table but are filtered out of every public `/api/categories` response.
- **Public side**: storefront rail (`CategoryRail`, 10 + "Xem tất cả"),
  the full list at `/danh-muc` (`CategoryListPage`), and the detail grid
  (`CategoryDetailPage`) at `/danh-muc/:id`; see `docs/category-feature.md` for
  the full feature (DB schema, public API, storefront composition).

## Banners (homepage hero)

`BannersPage.tsx` — admin-managed slides for the homepage carousel.

- **Fields**: `image_url` (required), `link_url` (optional click-through, internal `/path` or external `https://…`), `alt_text` (optional), `is_active` (toggle), `sort_order`.
- **Add**: modal with one-file upload (S3-first); image goes to `s3://…/banners/`. If the modal is dismissed without saving, the upload is purged via `DELETE /api/admin/uploads` (no orphans).
- **Edit**: same modal — replacing the image purges the previous file server-side after the `PUT` succeeds.
- **Reorder**: `↑ / ↓` arrows swap `sort_order` with the neighbour; persisted via `PATCH /reorder`.
- **Toggle visibility**: `✅ / 🚫` button calls `PUT { is_active }` without opening the modal.
- **Delete**: removes the row and the S3 image (best-effort).
- **Public side**: `BannerCarousel.tsx` (auto-rotates every 5 s, pauses on hover, arrows + dots); see `docs/banner-feature.md`.
