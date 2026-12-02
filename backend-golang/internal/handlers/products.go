package handlers

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"inanhxink/backend-golang/internal/config"
)

func rewriteProductCDN(row map[string]any) {
	if thumb, ok := row["thumbnail_url"].(string); !ok || strings.TrimSpace(thumb) == "" {
		if images, ok := row["images"].([]any); ok && len(images) > 0 {
			if first, ok := images[0].(string); ok && strings.TrimSpace(first) != "" {
				row["thumbnail_url"] = first
			}
		}
	}
	config.CdnURLField(row, "thumbnail_url")
	config.CdnArrayField(row, "images")
	config.CdnURLField(row, "video_url")
}

// GET /api/products?type=&category_ids=1,2&min_price=&max_price=&sort=&page=&limit=
func ListProducts(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	page := Clamp(IntParam(q.Get("page"), 1), 1, 1<<30)
	limit := Clamp(IntParam(q.Get("limit"), 12), 1, 48)
	offset := (page - 1) * limit

	params := []any{}
	conditions := []string{"p.is_active = true", "p.is_draft = false"}

	if t := q.Get("type"); t != "" {
		params = append(params, t)
		conditions = append(conditions, fmt.Sprintf("p.type = $%d", len(params)))
	}
	if v := q.Get("min_price"); v != "" {
		if n, err := strconv.ParseFloat(v, 64); err == nil {
			params = append(params, n)
			conditions = append(conditions, fmt.Sprintf("p.price >= $%d", len(params)))
		}
	}
	if v := q.Get("max_price"); v != "" {
		if n, err := strconv.ParseFloat(v, 64); err == nil {
			params = append(params, n)
			conditions = append(conditions, fmt.Sprintf("p.price <= $%d", len(params)))
		}
	}
	if v := q.Get("category_ids"); v != "" {
		ids := parseIntList(v)
		if len(ids) > 0 {
			params = append(params, ids)
			conditions = append(conditions, fmt.Sprintf(
				"p.id IN (SELECT product_id FROM product_category_map WHERE category_id = ANY($%d::int[]))", len(params),
			))
		}
	}
	if v := strings.TrimSpace(q.Get("q")); v != "" {
		params = append(params, "%"+strings.ToLower(v)+"%")
		conditions = append(conditions, fmt.Sprintf(
			"LOWER(p.name) LIKE $%d",
			len(params),
		))
	}

	where := "WHERE " + strings.Join(conditions, " AND ")

	// Type pages follow the admin catalog order. Lists without a type
	// (category, search, related products) stay on updated_at.
	orderBy := "ORDER BY p.updated_at DESC, p.created_at DESC"
	if q.Get("type") != "" {
		orderBy = "ORDER BY p.sort_order ASC, p.id ASC"
	}
	switch q.Get("sort") {
	case "newest":
		orderBy = "ORDER BY p.created_at DESC, p.id DESC"
	case "price_asc":
		orderBy = "ORDER BY p.price ASC, p.sort_order ASC, p.id ASC"
	case "price_desc":
		orderBy = "ORDER BY p.price DESC, p.sort_order ASC, p.id ASC"
	}

	countRow := config.DB.QueryRow(
		context.Background(),
		fmt.Sprintf(`SELECT COUNT(DISTINCT p.id) AS total FROM products p LEFT JOIN product_category_map m ON m.product_id = p.id %s`, where),
		params...,
	)
	var total int
	if err := countRow.Scan(&total); err != nil {
		InternalError(w, err)
		return
	}

	params = append(params, limit, offset)
	rows, err := config.DB.Query(
		context.Background(),
		fmt.Sprintf(`SELECT p.id, p.name, p.description, p.price, p.images, p.thumbnail_url, p.type, p.is_best_seller,
			p.max_upload_images, p.sold_count, p.average_rating, p.review_count,
			p.tiktok_url, p.instagram_url, p.discount_price, p.discount_from, p.discount_to,
			COALESCE(json_agg(json_build_object('id', pc.id, 'name', pc.name)) FILTER (WHERE pc.id IS NOT NULL), '[]') AS categories
		FROM products p
		LEFT JOIN product_category_map m  ON m.product_id  = p.id
		LEFT JOIN product_categories   pc ON pc.id = m.category_id
		%s GROUP BY p.id %s
		LIMIT $%d OFFSET $%d`, where, orderBy, len(params)-1, len(params)),
		params...,
	)
	if err != nil {
		InternalError(w, err)
		return
	}
	products, err := CollectRows(rows)
	if err != nil {
		InternalError(w, err)
		return
	}
	for _, p := range products {
		rewriteProductCDN(p)
	}
	attachVariantPrices(products)
	OK(w, map[string]any{"success": true, "products": products, "total": total, "page": page, "limit": limit})
}

// GET /api/products/featured-on-home
func ListFeaturedProducts(w http.ResponseWriter, r *http.Request) {
	rows, err := config.DB.Query(context.Background(), `
		SELECT p.id, p.name, p.description, p.price, p.images, p.thumbnail_url, p.type,
			p.max_upload_images, p.sold_count, p.average_rating, p.review_count,
			p.is_best_seller, p.tiktok_url, p.instagram_url,
			p.discount_price, p.discount_from, p.discount_to, p.home_sort_order,
			COALESCE(json_agg(json_build_object('id', pc.id, 'name', pc.name)) FILTER (WHERE pc.id IS NOT NULL), '[]') AS categories
		FROM products p
		LEFT JOIN product_category_map m  ON m.product_id  = p.id
		LEFT JOIN product_categories   pc ON pc.id = m.category_id
		WHERE p.is_active = TRUE AND p.is_draft = FALSE AND p.is_featured_on_home = TRUE
		GROUP BY p.id ORDER BY p.home_sort_order ASC, p.id ASC`)
	if err != nil {
		InternalError(w, err)
		return
	}
	products, err := CollectRows(rows)
	if err != nil {
		InternalError(w, err)
		return
	}
	for _, p := range products {
		rewriteProductCDN(p)
	}
	attachVariantPrices(products)
	OK(w, map[string]any{"success": true, "products": products})
}

// GET /api/products/:id
func GetProduct(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	rows, err := config.DB.Query(context.Background(), `
		SELECT p.id, p.name, p.description, p.price, p.images, p.thumbnail_url, p.video_url, p.type, p.is_active,
			p.max_upload_images, p.sold_count, p.average_rating, p.review_count,
			p.is_best_seller, p.tiktok_url, p.instagram_url, p.created_at,
			p.discount_price, p.discount_from, p.discount_to,
			COALESCE(json_agg(json_build_object('id', pc.id, 'name', pc.name)) FILTER (WHERE pc.id IS NOT NULL), '[]') AS categories
		FROM products p
		LEFT JOIN product_category_map m  ON m.product_id  = p.id
		LEFT JOIN product_categories   pc ON pc.id = m.category_id
		WHERE p.id = $1 AND p.is_active = true AND p.is_draft = false
		GROUP BY p.id`, id)
	if err != nil {
		InternalError(w, err)
		return
	}
	row, err := CollectOne(rows)
	if err != nil || row == nil {
		NotFound(w)
		return
	}

	// Every product view bumps the sold counter by 1 (best-effort; a failure
	// here must not block serving the product). trg_products_updated_at
	// ignores sold_count-only and sort_order-only changes so a view never
	// bumps updated_at. Type pages order by sort_order; other lists still
	// use updated_at.
	var newSold int64
	if err := config.DB.QueryRow(context.Background(),
		`UPDATE products SET sold_count = sold_count + 1 WHERE id = $1 RETURNING sold_count`,
		id,
	).Scan(&newSold); err == nil {
		row["sold_count"] = newSold
	}

	rewriteProductCDN(row)

	// Fetch variants (CDN-rewritten images)
	variantRows, err := config.DB.Query(context.Background(), `
		SELECT id, name, price, discount_price, discount_from, discount_to, image, sort_order
		FROM product_variants
		WHERE product_id = $1
		ORDER BY sort_order ASC, id ASC`, id)
	if err != nil {
		InternalError(w, err)
		return
	}
	variants, err := CollectRows(variantRows)
	if err != nil {
		InternalError(w, err)
		return
	}
	if variants == nil {
		variants = []map[string]any{}
	}
	for _, v := range variants {
		if img, ok := v["image"].(string); ok && img != "" {
			v["image"] = config.CdnStr(img)
		}
	}
	row["variants"] = variants

	OK(w, map[string]any{"success": true, "product": row})
}

func parseIntList(s string) []int {
	parts := strings.Split(s, ",")
	var ids []int
	for _, p := range parts {
		if n, err := strconv.Atoi(strings.TrimSpace(p)); err == nil {
			ids = append(ids, n)
		}
	}
	return ids
}

func productRowID(value any) (int32, bool) {
	switch id := value.(type) {
	case int32:
		return id, true
	case int64:
		return int32(id), true
	case int:
		return int32(id), true
	default:
		return 0, false
	}
}

// attachVariantPrices adds each product's variant prices so listing cards can
// show the same lowest–highest range as the product page. products.price stays
// the lowest price for sort and filters.
func attachVariantPrices(products []map[string]any) {
	if len(products) == 0 {
		return
	}
	ids := make([]int32, 0, len(products))
	for _, product := range products {
		if id, ok := productRowID(product["id"]); ok {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return
	}
	rows, err := config.DB.Query(context.Background(), `
		SELECT product_id, price::float8, discount_price::float8, discount_from, discount_to
		FROM product_variants
		WHERE product_id = ANY($1)
		ORDER BY sort_order ASC, id ASC`, ids)
	if err != nil {
		log.Printf("attachVariantPrices: %v", err)
		return
	}
	defer rows.Close()

	byProduct := map[int32][]map[string]any{}
	for rows.Next() {
		var productID int32
		var price float64
		var discountPrice *float64
		var discountFrom, discountTo *time.Time
		if err := rows.Scan(&productID, &price, &discountPrice, &discountFrom, &discountTo); err != nil {
			log.Printf("attachVariantPrices scan: %v", err)
			return
		}
		item := map[string]any{
			"price":          price,
			"discount_price": nil,
			"discount_from":  nil,
			"discount_to":    nil,
		}
		if discountPrice != nil {
			item["discount_price"] = *discountPrice
		}
		if discountFrom != nil {
			item["discount_from"] = discountFrom.Format(time.RFC3339)
		}
		if discountTo != nil {
			item["discount_to"] = discountTo.Format(time.RFC3339)
		}
		byProduct[productID] = append(byProduct[productID], item)
	}
	if err := rows.Err(); err != nil {
		log.Printf("attachVariantPrices rows: %v", err)
		return
	}
	for _, product := range products {
		id, ok := productRowID(product["id"])
		if !ok {
			continue
		}
		if prices := byProduct[id]; len(prices) > 0 {
			product["variant_prices"] = prices
		}
	}
}
