import axios from 'axios';
import type { AdminProductReview } from '../types';

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL || '',
  headers: { 'Content-Type': 'application/json' },
});

// Attach JWT token to every request
api.interceptors.request.use(config => {
  const token = localStorage.getItem('admin_token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// On 401 clear token and redirect to login
api.interceptors.response.use(
  res => res,
  err => {
    if (err.response?.status === 401) {
      localStorage.removeItem('admin_token');
      localStorage.removeItem('admin_username');
      window.location.href = '/admin/login';
    }
    return Promise.reject(err);
  }
);

export default api;

export interface StaffRole {
  id: number;
  name: string;
  is_system: boolean;
}

export interface AuthUser {
  id: number;
  username: string;
  display_name: string;
  is_active: boolean;
  role: StaffRole;
  permissions: string[];
}

export interface RoleRecord extends StaffRole {
  description: string;
  permissions: string[];
}

export interface PermissionArea {
  key: string;
  label: string;
  actions: string[];
}

export interface StaffUser {
  id: number;
  username: string;
  display_name: string;
  is_active: boolean;
  role: StaffRole;
}

export function apiErrorMessage(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err)) {
    const msg = (err.response?.data as { error?: string } | undefined)?.error;
    if (msg) return msg;
  }
  return fallback;
}

export const authApi = {
  login: (username: string, password: string) =>
    api.post<{ success: boolean; token: string; username: string; user: AuthUser }>('/api/admin/auth/login', { username, password }),
  me: () => api.get<{ success: boolean; user: AuthUser }>('/api/admin/auth/me'),
  updateProfile: (displayName: string) =>
    api.put<{ success: boolean; user: AuthUser }>('/api/admin/auth/profile', { display_name: displayName }),
  changePassword: (currentPassword: string, newPassword: string) =>
    api.post<{ success: boolean }>('/api/admin/auth/password', {
      current_password: currentPassword,
      new_password: newPassword,
    }),
};

export const templatesApi = {
  list:   ()                      => api.get('/api/admin/templates'),
  get:    (id: number)            => api.get(`/api/admin/templates/${id}`),
  create: (data: unknown)         => api.post('/api/admin/templates', data),
  update: (id: number, data: unknown) => api.put(`/api/admin/templates/${id}`, data),
  delete: (id: number)            => api.delete(`/api/admin/templates/${id}`),
};

export const ordersApi = {
  list: (params?: Record<string, string | number>) => api.get('/api/admin/orders', { params }),
  get:  (id: number)  => api.get(`/api/admin/orders/${id}`),
  updateStatus: (id: number, data: { payment_status?: string; keychain_delivery_status?: string }) =>
    api.patch(`/api/admin/orders/${id}/status`, data),
};

export const qrNamesApi = {
  /** Frees a QR name for reuse: deletes its qr_codes row and S3 images, keeps orders. */
  release: (qrName: string) =>
    api.delete<{
      success: boolean;
      qrName: string;
      ordersReleased: number;
      qrCodeDeleted: boolean;
      s3Deleted: number;
      message: string;
    }>(`/api/admin/qr-names/${encodeURIComponent(qrName)}`),
  /** Sets background music volume (0–1) for one live QR and its unreleased orders. */
  updateVolume: (qrName: string, musicVolume: number) =>
    api.patch<{ success: boolean; qrName: string; musicVolume: number }>(
      `/api/admin/qr-names/${encodeURIComponent(qrName)}/volume`,
      { musicVolume },
    ),
};

export const productOrdersApi = {
  list: (params?: Record<string, string | number>) => api.get('/api/admin/product-orders', { params }),
  get:  (id: number)  => api.get(`/api/admin/product-orders/${id}`),
  updateStatus: (id: number, data: { payment_status: string }) =>
    api.patch(`/api/admin/product-orders/${id}/status`, data),
  listFulfillment: (fulfillment_status?: string, limit?: number, offset?: number) =>
    api.get('/api/admin/product-orders/fulfillment', {
      params: {
        ...(fulfillment_status ? { fulfillment_status } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(offset !== undefined ? { offset } : {}),
      },
    }),
  updateFulfillment: (id: number, fulfillment_status: string, tracking_code?: string, shipping_carrier?: string) =>
    api.patch(`/api/admin/product-orders/${id}/fulfillment`, { fulfillment_status, tracking_code, shipping_carrier }),
  updateQRKeychainFulfillment: (id: number, fulfillment_status: string, tracking_code?: string, shipping_carrier?: string) =>
    api.patch(`/api/admin/orders/${id}/fulfillment`, { fulfillment_status, tracking_code, shipping_carrier }),
  searchOrder: (params: { invoice?: string; name?: string; phone?: string }) =>
    api.get('/api/admin/orders/search', { params }),
  updateProductOrderItems: (id: number, items: unknown[], customer?: { name?: string; phone?: string; address?: string }) =>
    api.patch(`/api/admin/product-orders/${id}/items`, {
      items,
      ...(customer?.name    && { customer_name:    customer.name }),
      ...(customer?.phone   && { customer_phone:   customer.phone }),
      ...(customer?.address && { customer_address: customer.address }),
    }),
};

export const vouchersApi = {
  list:   ()                      => api.get('/api/admin/vouchers'),
  create: (data: unknown)         => api.post('/api/admin/vouchers', data),
  update: (id: number, data: unknown) => api.put(`/api/admin/vouchers/${id}`, data),
  delete: (id: number)            => api.delete(`/api/admin/vouchers/${id}`),
};

export const metadataApi = {
  get:    ()                              => api.get('/api/admin/metadata'),
  update: (data: Record<string, string>) => api.put('/api/admin/metadata', data),
};

export interface ProductVideoJob {
  id: number;
  status: 'uploading' | 'processing' | 'ready' | 'failed' | 'cancelled';
  outputUrl: string | null;
  error: string | null;
  progress: number;
  applyOnSuccess: boolean;
}

export const productsApi = {
  list:      (type: string, page = 1, limit = 20) => api.get('/api/admin/products', { params: { type, page, limit } }),
  checkName: (name: string, type: string, excludeId?: number) =>
    api.post<{ success: boolean; available: boolean; message?: string }>(
      '/api/admin/products/check-name',
      { name, type, ...(excludeId != null ? { excludeId } : {}) },
    ),
  reserve:   (name: string, type: string) => api.post<{ success: boolean; productId: number }>('/api/admin/products/reserve', { name, type }),
  create:    (data: unknown)             => api.post('/api/admin/products', data),
  update:    (id: number, data: unknown) => api.put(`/api/admin/products/${id}`, data),
  presignVideo: (id: number, file: File) =>
    api.post<{ success: boolean; jobId: number; uploadUrl: string; publicUrl: string; headers: Record<string, string> }>(
      `/api/admin/products/${id}/video/presign`,
      { contentType: file.type, size: file.size, filename: file.name },
    ),
  startVideoJob: (id: number, jobId: number) =>
    api.post<{ success: boolean; jobId: number; status: string }>(`/api/admin/products/${id}/video/jobs/${jobId}/process`),
  getVideoJob: (id: number, jobId: number) =>
    api.get<{ success: boolean; job: ProductVideoJob }>(`/api/admin/products/${id}/video/jobs/${jobId}`),
  latestVideoJob: (id: number) =>
    api.get<{ success: boolean; job: ProductVideoJob | null }>(`/api/admin/products/${id}/video/job`),
  commitVideoJob: (id: number, jobId: number) =>
    api.post<{ success: boolean; status: string }>(`/api/admin/products/${id}/video/jobs/${jobId}/commit`),
  cancelVideoJob: (id: number, jobId: number) =>
    api.post(`/api/admin/products/${id}/video/jobs/${jobId}/cancel`),
  delete:    (id: number)                => api.delete(`/api/admin/products/${id}`),
  reorder:   (id: number, direction: 'up' | 'down') =>
    api.patch('/api/admin/products/reorder', { id, direction }),
  // Featured-on-home — admin-curated set displayed on the public /home page.
  listFeaturedOnHome: () => api.get('/api/admin/products/featured-on-home'),
  reorderFeaturedOnHome: (items: { id: number; sort_order: number }[]) =>
    api.patch('/api/admin/products/featured-on-home/reorder', { items }),
  listReviews: (productId: number, params?: { page?: number; limit?: number }) =>
    api.get<{ success: boolean; reviews: AdminProductReview[]; total: number; page: number; limit: number }>(
      `/api/admin/products/${productId}/reviews`,
      { params },
    ),
  createReview: (productId: number, body: {
    rating: number;
    comment: string;
    customer_name: string;
    invoice_number: string;
    ordered_product_label: string;
  }) => api.post(`/api/admin/products/${productId}/reviews`, body),
  deleteReview: (productId: number, reviewId: number) =>
    api.delete(`/api/admin/products/${productId}/reviews/${reviewId}`),
};

export const productVariantsApi = {
  list:   (productId: number) => api.get(`/api/admin/products/${productId}/variants`),
  upsert: (productId: number, variants: unknown[]) => api.put(`/api/admin/products/${productId}/variants`, variants),
  delete: (productId: number, variantId: number) => api.delete(`/api/admin/products/${productId}/variants/${variantId}`),
};

export const productCategoriesApi = {
  list:   (type?: string) => api.get('/api/admin/product-categories', { params: type ? { type } : {} }),
  create: (data: unknown) => api.post('/api/admin/product-categories', data),
  update: (id: number, data: unknown) => api.put(`/api/admin/product-categories/${id}`, data),
  delete: (id: number)    => api.delete(`/api/admin/product-categories/${id}`),
};

export const uploadApi = {
  images: (files: File[], folder = 'product-new', watermark = false) => {
    const form = new FormData();
    files.forEach(f => form.append('files', f));
    return api.post<{ success: boolean; urls: string[] }>(
      `/api/upload?prefix=products/${folder}&watermark=${watermark}`,
      form,
      { headers: { 'Content-Type': 'multipart/form-data' } }
    );
  },
  testimonials: (files: File[], watermark = false) => {
    const form = new FormData();
    files.forEach(f => form.append('files', f));
    const url = `/api/upload?prefix=testimonials${watermark ? '&watermark=true' : ''}`;
    return api.post<{ success: boolean; urls: string[] }>(
      url,
      form,
      { headers: { 'Content-Type': 'multipart/form-data' } }
    );
  },
  banners: (files: File[]) => {
    const form = new FormData();
    files.forEach(f => form.append('files', f));
    return api.post<{ success: boolean; urls: string[] }>(
      '/api/upload?prefix=banners',
      form,
      { headers: { 'Content-Type': 'multipart/form-data' } }
    );
  },
  categoryImage: (files: File[]) => {
    const form = new FormData();
    files.forEach(f => form.append('files', f));
    return api.post<{ success: boolean; urls: string[] }>(
      '/api/upload?prefix=categories',
      form,
      { headers: { 'Content-Type': 'multipart/form-data' } }
    );
  },
  heroShots: (files: File[]) => {
    const form = new FormData();
    files.forEach(f => form.append('files', f));
    return api.post<{ success: boolean; urls: string[] }>(
      '/api/upload?prefix=hero-shots',
      form,
      { headers: { 'Content-Type': 'multipart/form-data' } }
    );
  },
  /** Upload one or more product-page banner slides. Stored under
   *  s3://.../product-banner/. The DB stores raw S3 URLs; the public
   *  /api/metadata route rewrites them to CDN URLs at response time. */
  productBanner: (files: File[]) => {
    const form = new FormData();
    files.forEach(f => form.append('files', f));
    return api.post<{ success: boolean; urls: string[] }>(
      '/api/upload?prefix=product-banner',
      form,
      { headers: { 'Content-Type': 'multipart/form-data' } }
    );
  },
  inAnhPriceImage: (files: File[]) => {
    const form = new FormData();
    files.forEach(f => form.append('files', f));
    return api.post<{ success: boolean; urls: string[] }>(
      '/api/upload?prefix=in-anh-price',
      form,
      { headers: { 'Content-Type': 'multipart/form-data' } }
    );
  },
  inAnhGallery: (files: File[]) => {
    const form = new FormData();
    files.forEach(f => form.append('files', f));
    return api.post<{ success: boolean; urls: string[] }>(
      '/api/upload?prefix=in-anh-gallery',
      form,
      { headers: { 'Content-Type': 'multipart/form-data' } }
    );
  },
  qrTemplateThumbnail: (files: File[], templateType = 'template') => {
    const form = new FormData();
    files.forEach(f => form.append('files', f));
    const folder = templateType.trim() || 'template';
    return api.post<{ success: boolean; urls: string[] }>(
      `/api/upload?prefix=templates/${encodeURIComponent(folder)}`,
      form,
      { headers: { 'Content-Type': 'multipart/form-data' } }
    );
  },
  /** Best-effort removal of S3 objects by their public URLs. Used to clean
   *  up orphans from cancelled uploads. Never throws — caller can fire-and-forget. */
  deleteMany: (urls: string[]) =>
    api.delete<{ success: boolean; results: { url: string; deleted: boolean }[] }>(
      '/api/admin/uploads',
      { data: { urls } },
    ).catch(err => {
      console.warn('[uploadApi.deleteMany] failed:', err);
      return null;
    }),
};

export type TestimonialBulkItem = {
  image_url:            string;
  reviewer_name?:       string | null;
  caption?:             string | null;
  is_featured?:         boolean;
  is_featured_on_home?: boolean;
};

export const bannersApi = {
  list:    ()                          => api.get('/api/admin/banners'),
  create:  (data: unknown)             => api.post('/api/admin/banners', data),
  update:  (id: number, data: unknown) => api.put(`/api/admin/banners/${id}`, data),
  reorder: (items: { id: number; sort_order: number }[]) =>
    api.patch('/api/admin/banners/reorder', { items }),
  delete:  (id: number)                => api.delete(`/api/admin/banners/${id}`),
};

export const heroShotsApi = {
  list:   () => api.get<{ success: boolean; hero_shots: import('../types').HeroShot[] }>(
    '/api/admin/hero-shots',
  ),
  update: (slot: 0 | 1 | 2, data: { image_url?: string | null; caption?: string | null }) =>
    api.put<{ success: boolean; hero_shot: import('../types').HeroShot }>(
      `/api/admin/hero-shots/${slot}`,
      data,
    ),
};

export const testimonialsApi = {
  list:    ()                    => api.get('/api/admin/testimonials'),
  create:  (data: unknown)       => api.post('/api/admin/testimonials', data),
  bulk:    (items: TestimonialBulkItem[]) =>
    api.post<{ success: boolean; testimonials: unknown[] }>('/api/admin/testimonials/bulk', { items }),
  update:  (id: number, data: unknown) => api.put(`/api/admin/testimonials/${id}`, data),
  reorder: (items: { id: number; sort_order: number }[]) =>
    api.patch('/api/admin/testimonials/reorder', { items }),
  delete:  (id: number)          => api.delete(`/api/admin/testimonials/${id}`),
};

export const rolesApi = {
  catalog: () => api.get<{ success: boolean; areas: PermissionArea[] }>('/api/admin/roles/catalog'),
  list: () => api.get<{ success: boolean; roles: RoleRecord[] }>('/api/admin/roles'),
  create: (data: { name: string; description: string; permissions: string[] }) =>
    api.post<{ success: boolean; id: number }>('/api/admin/roles', data),
  update: (id: number, data: { name: string; description: string; permissions: string[] }) =>
    api.put(`/api/admin/roles/${id}`, data),
  delete: (id: number) => api.delete(`/api/admin/roles/${id}`),
};

export const usersApi = {
  list: () => api.get<{ success: boolean; users: StaffUser[] }>('/api/admin/users'),
  create: (data: { username: string; password: string; display_name: string; role_id: number }) =>
    api.post<{ success: boolean; id: number }>('/api/admin/users', data),
  update: (id: number, data: { display_name: string; role_id: number; is_active: boolean }) =>
    api.put(`/api/admin/users/${id}`, data),
  resetPassword: (id: number, password: string) =>
    api.post(`/api/admin/users/${id}/password`, { password }),
};
