package admin

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"inanhxink/backend-golang/internal/config"
	"inanhxink/backend-golang/internal/handlers"
)

const productSelectWithCategories = `
	SELECT p.*,
		COALESCE(json_agg(json_build_object('id', pc.id, 'name', pc.name))
			FILTER (WHERE pc.id IS NOT NULL), '[]') AS categories
	FROM products p
	LEFT JOIN product_category_map m  ON m.product_id  = p.id
	LEFT JOIN product_categories   pc ON pc.id = m.category_id`

// GET /api/admin/products?type=&page=&limit=
func ListProducts(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	page := handlers.Clamp(handlers.IntParam(q.Get("page"), 1), 1, 1<<30)
	limit := handlers.Clamp(handlers.IntParam(q.Get("limit"), 20), 1, 100)
	offset := (page - 1) * limit

	conditions := []string{"p.is_draft = false"}
	params := []any{}
	idx := 1
	if t := q.Get("type"); t != "" {
		if !allowProductList(w, r, t) {
			return
		}
		params = append(params, t)
		conditions = append(conditions, fmt.Sprintf("p.type = $%d", idx))
		idx++
	} else {
		types := viewableProductTypes(r)
		if len(types) == 0 {
			handlers.OK(w, map[string]any{"success": true, "products": []any{}, "total": 0, "page": page, "limit": limit})
			return
		}
		params = append(params, types)
		conditions = append(conditions, fmt.Sprintf("p.type = ANY($%d)", idx))
		idx++
	}
	where := "WHERE " + strings.Join(conditions, " AND ")

	countRow := config.DB.QueryRow(context.Background(),
		fmt.Sprintf("SELECT COUNT(DISTINCT p.id) AS total FROM products p %s", where), params...)
	var total int
	countRow.Scan(&total) //nolint

	rows, err := config.DB.Query(context.Background(),
		fmt.Sprintf(`%s %s GROUP BY p.id ORDER BY p.sort_order ASC, p.id ASC LIMIT $%d OFFSET $%d`,
			productSelectWithCategories, where, idx, idx+1),
		append(params, limit, offset)...)
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	products, err := handlers.CollectRows(rows)
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	AttachLatestVideoJobs(products)
	handlers.OK(w, map[string]any{"success": true, "products": products, "total": total, "page": page, "limit": limit})
}

// GET /api/admin/products/featured-on-home
func ListFeaturedProducts(w http.ResponseWriter, r *http.Request) {
	rows, err := config.DB.Query(context.Background(), productSelectWithCategories+`
		WHERE p.is_featured_on_home = TRUE
		GROUP BY p.id ORDER BY p.home_sort_order ASC, p.id ASC`)
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	products, err := handlers.CollectRows(rows)
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	handlers.OK(w, map[string]any{"success": true, "products": products})
}

// PATCH /api/admin/products/featured-on-home/reorder
func ReorderFeaturedProducts(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Items []struct {
			ID        int `json:"id"`
			SortOrder int `json:"sort_order"`
		} `json:"items"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Items) == 0 {
		handlers.BadRequest(w, "items array required")
		return
	}
	tx, err := config.DB.Begin(context.Background())
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	defer tx.Rollback(context.Background()) //nolint
	for _, it := range body.Items {
		tx.Exec(context.Background(), //nolint
			"UPDATE products SET home_sort_order = $1 WHERE id = $2 AND is_featured_on_home = TRUE",
			it.SortOrder, it.ID)
	}
	if err := tx.Commit(context.Background()); err != nil {
		handlers.InternalError(w, err)
		return
	}
	handlers.OK(w, map[string]any{"success": true})
}

// PATCH /api/admin/products/reorder
// Body: { "id": 1, "direction": "up" | "down" }
// Swaps the product with its neighbour in the type-page catalog order.
func ReorderProduct(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID        int    `json:"id"`
		Direction string `json:"direction"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.ID == 0 {
		handlers.BadRequest(w, "id required")
		return
	}
	if body.Direction != "up" && body.Direction != "down" {
		handlers.BadRequest(w, "direction must be up or down")
		return
	}

	var productType string
	err := config.DB.QueryRow(context.Background(),
		`SELECT type FROM products WHERE id = $1 AND is_draft = false`, body.ID).
		Scan(&productType)
	if err == pgx.ErrNoRows {
		handlers.NotFound(w)
		return
	}
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	if !allowProductAction(w, r, productType, "update") {
		return
	}

	tx, err := config.DB.Begin(context.Background())
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	defer tx.Rollback(context.Background()) //nolint

	rows, err := tx.Query(context.Background(), `
		SELECT id FROM products
		WHERE type = $1 AND is_draft = false
		ORDER BY sort_order ASC, id ASC
		FOR UPDATE`, productType)
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	ids := make([]int, 0)
	for rows.Next() {
		var id int
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			handlers.InternalError(w, err)
			return
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		handlers.InternalError(w, err)
		return
	}
	rows.Close()

	idx := -1
	for i, id := range ids {
		if id == body.ID {
			idx = i
			break
		}
	}
	target := idx - 1
	if body.Direction == "down" {
		target = idx + 1
	}
	if idx < 0 || target < 0 || target >= len(ids) {
		handlers.OK(w, map[string]any{"success": true, "moved": false})
		return
	}
	ids[idx], ids[target] = ids[target], ids[idx]
	for i, id := range ids {
		if _, err := tx.Exec(context.Background(),
			`UPDATE products SET sort_order = $1 WHERE id = $2`, i+1, id); err != nil {
			handlers.InternalError(w, err)
			return
		}
	}
	if err := tx.Commit(context.Background()); err != nil {
		handlers.InternalError(w, err)
		return
	}
	handlers.OK(w, map[string]any{"success": true, "moved": true})
}

// nextCatalogSortOrder is one less than the current minimum for this type,
// so a newly created product shows first until an admin moves it.
func nextCatalogSortOrder(tx pgx.Tx, productType string) (int, error) {
	var n int
	err := tx.QueryRow(context.Background(),
		`SELECT COALESCE(MIN(sort_order), 1) - 1 FROM products WHERE type = $1`,
		productType).Scan(&n)
	return n, err
}

// GET /api/admin/products/:id
func GetProduct(w http.ResponseWriter, r *http.Request) {
	if !allowProductByID(w, r, "view") {
		return
	}
	rows, err := config.DB.Query(context.Background(),
		productSelectWithCategories+` WHERE p.id = $1 GROUP BY p.id`, chi.URLParam(r, "id"))
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	row, err := handlers.CollectOne(rows)
	if err != nil || row == nil {
		handlers.NotFound(w)
		return
	}
	handlers.OK(w, map[string]any{"success": true, "product": row})
}

// POST /api/admin/products/check-name
// Optional excludeId lets an edit-mode rename ignore the product being renamed.
func CheckProductName(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name      string `json:"name"`
		Type      string `json:"type"`
		ExcludeID *int   `json:"excludeId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Name == "" || body.Type == "" {
		handlers.BadRequest(w, "name and type are required")
		return
	}
	action := "create"
	if body.ExcludeID != nil {
		action = "update"
	}
	if !allowProductAction(w, r, body.Type, action) {
		return
	}
	var id int
	var err error
	if body.ExcludeID != nil {
		err = config.DB.QueryRow(context.Background(),
			`SELECT id FROM products
			 WHERE LOWER(name) = LOWER($1) AND type = $2 AND is_draft = false AND id <> $3
			 LIMIT 1`,
			body.Name, body.Type, *body.ExcludeID).Scan(&id)
	} else {
		err = config.DB.QueryRow(context.Background(),
			"SELECT id FROM products WHERE LOWER(name) = LOWER($1) AND type = $2 AND is_draft = false LIMIT 1",
			body.Name, body.Type).Scan(&id)
	}
	if err == nil {
		handlers.OK(w, map[string]any{"success": true, "available": false, "message": "Tên sản phẩm đã tồn tại"})
		return
	}
	handlers.OK(w, map[string]any{"success": true, "available": true})
}

// POST /api/admin/products/reserve — creates a draft product to get an ID for S3 uploads.
func ReserveProduct(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name string `json:"name"`
		Type string `json:"type"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Name == "" || body.Type == "" {
		handlers.BadRequest(w, "name and type are required")
		return
	}
	if !allowProductAction(w, r, body.Type, "create") {
		return
	}
	tx, err := config.DB.Begin(context.Background())
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	defer tx.Rollback(context.Background()) //nolint
	sortOrder, err := nextCatalogSortOrder(tx, body.Type)
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	var productID int
	if err := tx.QueryRow(context.Background(), `
		INSERT INTO products (name, type, price, images, is_active, is_draft, sort_order)
		VALUES ($1, $2, 0, '[]', false, true, $3) RETURNING id`,
		body.Name, body.Type, sortOrder).Scan(&productID); err != nil {
		handlers.InternalError(w, err)
		return
	}
	if err := tx.Commit(context.Background()); err != nil {
		handlers.InternalError(w, err)
		return
	}
	handlers.Created(w, map[string]any{"success": true, "productId": productID})
}

// POST /api/admin/products
func CreateProduct(w http.ResponseWriter, r *http.Request) {
	var body map[string]any
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		handlers.BadRequest(w, "Invalid JSON")
		return
	}
	name, _ := body["name"].(string)
	productType, _ := body["type"].(string)
	price := body["price"]
	if name == "" || price == nil || productType == "" {
		handlers.BadRequest(w, "name, price, type required")
		return
	}
	if !allowProductAction(w, r, productType, "create") {
		return
	}

	isFeaturedOnHome, _ := body["is_featured_on_home"].(bool)

	tx, err := config.DB.Begin(context.Background())
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	defer tx.Rollback(context.Background()) //nolint

	catalogSort, err := nextCatalogSortOrder(tx, productType)
	if err != nil {
		handlers.InternalError(w, err)
		return
	}

	homeSortOrder := 0
	if isFeaturedOnHome {
		tx.QueryRow(context.Background(), //nolint
			"SELECT COALESCE(MAX(home_sort_order), 0) FROM products WHERE is_featured_on_home = TRUE").
			Scan(&homeSortOrder)
		homeSortOrder++
	}

	images := "[]"
	if imgs, ok := body["images"].([]any); ok {
		if b, err := json.Marshal(imgs); err == nil {
			images = string(b)
		}
	}
	thumbnailURL := body["thumbnail_url"]
	if s, ok := thumbnailURL.(string); ok && strings.TrimSpace(s) == "" {
		thumbnailURL = nil
	}

	isActive := true
	if v, ok := body["is_active"].(bool); ok {
		isActive = v
	}
	isBestSeller, _ := body["is_best_seller"].(bool)
	watermarkEnabled := true
	if v, ok := body["watermark_enabled"].(bool); ok {
		watermarkEnabled = v
	}
	maxUploadImages := 15
	if v, ok := body["max_upload_images"].(float64); ok && v >= 1 {
		maxUploadImages = int(v)
	}

	rows, err := tx.Query(context.Background(), `
		INSERT INTO products (name, description, price, images, thumbnail_url, type, is_active, is_best_seller,
			watermark_enabled, tiktok_url, instagram_url, discount_price, discount_from, discount_to,
			is_featured_on_home, home_sort_order, max_upload_images, sort_order)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
		name, body["description"], price, images, thumbnailURL, productType, isActive, isBestSeller,
		watermarkEnabled, body["tiktok_url"], body["instagram_url"],
		body["discount_price"], body["discount_from"], body["discount_to"],
		isFeaturedOnHome, homeSortOrder, maxUploadImages, catalogSort)
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	product, _ := handlers.CollectOne(rows)

	if catIDs, ok := body["category_ids"].([]any); ok {
		for _, id := range catIDs {
			tx.Exec(context.Background(), //nolint
				"INSERT INTO product_category_map (product_id, category_id) VALUES ($1,$2) ON CONFLICT DO NOTHING",
				product["id"], id)
		}
	}
	if err := tx.Commit(context.Background()); err != nil {
		handlers.InternalError(w, err)
		return
	}
	handlers.Created(w, map[string]any{"success": true, "product": product})
}

// PUT /api/admin/products/:id
func UpdateProduct(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var body map[string]any
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		handlers.BadRequest(w, "Invalid JSON")
		return
	}
	if !allowProductByID(w, r, "update") {
		return
	}
	if newType, _ := body["type"].(string); newType != "" {
		var current string
		err := config.DB.QueryRow(context.Background(), `SELECT type FROM products WHERE id = $1`, id).Scan(&current)
		if err == nil && newType != current && !allowProductAction(w, r, newType, "update") {
			return
		}
	}

	tx, err := config.DB.Begin(context.Background())
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	defer tx.Rollback(context.Background()) //nolint

	allowed := map[string]bool{
		"name": true, "description": true, "price": true, "images": true, "thumbnail_url": true, "video_url": true,
		"is_active": true, "is_best_seller": true, "watermark_enabled": true,
		"tiktok_url": true, "instagram_url": true,
		"discount_price": true, "discount_from": true, "discount_to": true,
		"max_upload_images": true, "sold_count": true,
	}

	if rawName, ok := body["name"].(string); ok {
		name := strings.TrimSpace(rawName)
		if name == "" {
			handlers.BadRequest(w, "name required")
			return
		}
		body["name"] = name
		var conflictID int
		var productType string
		if t, ok := body["type"].(string); ok && t != "" {
			productType = t
		} else {
			_ = tx.QueryRow(context.Background(),
				"SELECT type FROM products WHERE id = $1", id).Scan(&productType)
		}
		err := tx.QueryRow(context.Background(),
			`SELECT id FROM products
			 WHERE LOWER(name) = LOWER($1) AND type = $2 AND is_draft = false AND id::text <> $3
			 LIMIT 1`,
			name, productType, id).Scan(&conflictID)
		if err == nil {
			handlers.BadRequest(w, "Tên sản phẩm đã tồn tại")
			return
		}
	}

	setClauses := []string{}
	values := []any{}
	i := 1

	for k := range allowed {
		if v, ok := body[k]; ok {
			val := v
			if k == "images" {
				if imgs, ok := v.([]any); ok {
					if b, err := json.Marshal(imgs); err == nil {
						val = string(b)
					}
				}
			}
			if k == "thumbnail_url" || k == "video_url" {
				if s, ok := v.(string); ok && strings.TrimSpace(s) == "" {
					val = nil
				}
			}
			if k == "max_upload_images" {
				if n, ok := v.(float64); ok {
					if n < 1 {
						val = 15
					} else {
						val = int(n)
					}
				}
			}
			if k == "sold_count" {
				if n, ok := v.(float64); ok {
					if n < 0 {
						val = 0
					} else {
						val = int(n)
					}
				}
			}
			setClauses = append(setClauses, fmt.Sprintf("%s = $%d", k, i))
			values = append(values, val)
			i++
		}
	}

	// Handle is_featured_on_home — append to bottom of order when toggling on
	if v, ok := body["is_featured_on_home"].(bool); ok {
		setClauses = append(setClauses, fmt.Sprintf("is_featured_on_home = $%d", i))
		values = append(values, v)
		i++
		if v {
			var wasFeatured bool
			tx.QueryRow(context.Background(),
				"SELECT is_featured_on_home FROM products WHERE id = $1", id).Scan(&wasFeatured) //nolint
			if !wasFeatured {
				var maxOrder int
				tx.QueryRow(context.Background(), //nolint
					"SELECT COALESCE(MAX(home_sort_order), 0) FROM products WHERE is_featured_on_home = TRUE").
					Scan(&maxOrder)
				setClauses = append(setClauses, fmt.Sprintf("home_sort_order = $%d", i))
				values = append(values, maxOrder+1)
				i++
			}
		}
	}

	// Finalise a reserved draft
	setClauses = append(setClauses, fmt.Sprintf("is_draft = $%d", i))
	values = append(values, false)
	i++

	if len(setClauses) > 0 {
		values = append(values, id)
		if _, err := tx.Exec(context.Background(),
			fmt.Sprintf("UPDATE products SET %s WHERE id = $%d",
				joinClauses(setClauses), len(values)),
			values...); err != nil {
			handlers.InternalError(w, err)
			return
		}
	}

	// Update category mappings
	if catIDs, ok := body["category_ids"].([]any); ok {
		tx.Exec(context.Background(), "DELETE FROM product_category_map WHERE product_id = $1", id) //nolint
		for _, cid := range catIDs {
			tx.Exec(context.Background(), //nolint
				"INSERT INTO product_category_map (product_id, category_id) VALUES ($1,$2) ON CONFLICT DO NOTHING",
				id, cid)
		}
	}

	if err := tx.Commit(context.Background()); err != nil {
		handlers.InternalError(w, err)
		return
	}

	// Fetch updated product
	rows, err := config.DB.Query(context.Background(),
		"SELECT * FROM products WHERE id = $1", id)
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	product, err := handlers.CollectOne(rows)
	if err != nil || product == nil {
		handlers.NotFound(w)
		return
	}
	handlers.OK(w, map[string]any{"success": true, "product": product})
}

// DELETE /api/admin/products/:id (hard delete)
func DeleteProduct(w http.ResponseWriter, r *http.Request) {
	if !allowProductByID(w, r, "delete") {
		return
	}
	id := chi.URLParam(r, "id")
	result, err := config.DB.Exec(context.Background(),
		"DELETE FROM products WHERE id = $1", id)
	if err != nil {
		handlers.InternalError(w, err)
		return
	}
	if result.RowsAffected() == 0 {
		handlers.NotFound(w)
		return
	}
	handlers.OK(w, map[string]any{"success": true, "message": "Product deleted"})
}
