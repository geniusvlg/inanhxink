import axios from 'axios';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

export const healthCheck = async () => {
  const response = await api.get('/api/health');
  return response.data;
};

export const testDatabase = async () => {
  const response = await api.get('/api/test-db');
  return response.data;
};

// Templates
export const getTemplates = async () => {
  const response = await api.get('/api/templates');
  return response.data;
};

export const getTemplate = async (id: string) => {
  const response = await api.get(`/api/templates/${id}`);
  return response.data;
};

// Orders
export const checkQrName = async (qrName: string) => {
  const response = await api.post('/api/orders/check-qr-name', { qrName });
  return response.data;
};

export const createOrder = async (orderData: unknown) => {
  const response = await api.post('/api/orders', orderData);
  return response.data;
};

export const getOrder = async (id: string) => {
  const response = await api.get(`/api/orders/${id}`);
  return response.data;
};

// Vouchers
export const validateVoucher = async (code: string) => {
  const response = await api.post('/api/vouchers/validate', { code });
  return response.data;
};

// QR Codes
export const getQrCodeByName = async (qrName: string) => {
  const response = await api.get(`/api/qrcodes/${qrName}`);
  return response.data;
};

// File upload
const uploadFilesViaBackend = async (files: File[], qrName?: string): Promise<string[]> => {
  const formData = new FormData();
  files.forEach((f) => formData.append('files', f));
  const url = qrName ? `/api/upload?prefix=${encodeURIComponent('uploads/temp/' + qrName)}` : '/api/upload';
  const response = await api.post(url, formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return response.data.urls as string[];
};

type QRUploadKind = 'image' | 'voice';

interface QRUploadSignature {
  uploadUrl: string;
  publicUrl: string;
  headers: Record<string, string>;
}

const requestQRUploadSignature = async (
  file: File,
  qrName: string,
  kind: QRUploadKind,
): Promise<QRUploadSignature> => {
  const response = await api.post('/api/upload/qr/presign', {
    qrName,
    kind,
    contentType: file.type,
    size: file.size,
  });
  return response.data as QRUploadSignature;
};

const uploadDirectlyToS3 = async (
  file: File,
  qrName: string,
  kind: QRUploadKind,
): Promise<string> => {
  const signature = await requestQRUploadSignature(file, qrName, kind);
  const response = await fetch(signature.uploadUrl, {
    method: 'PUT',
    headers: signature.headers,
    body: file,
  });
  if (!response.ok) {
    throw new Error(`Direct S3 upload failed with status ${response.status}`);
  }
  return signature.publicUrl;
};

const loadImage = async (file: File): Promise<HTMLImageElement> => {
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
};

const prepareQRImage = async (file: File): Promise<File> => {
  const maxDimension = 2400;
  const source = await loadImage(file);
  const scale = Math.min(1, maxDimension / Math.max(source.naturalWidth, source.naturalHeight));
  const width = Math.max(1, Math.round(source.naturalWidth * scale));
  const height = Math.max(1, Math.round(source.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Canvas is unavailable');
  }
  context.drawImage(source, 0, 0, width, height);

  try {
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        result => result ? resolve(result) : reject(new Error('WebP conversion is unavailable')),
        'image/webp',
        0.97,
      );
    });
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'qr-image';
    return new File([blob], `${baseName}.webp`, { type: 'image/webp' });
  } finally {
    // Release the large canvas backing store promptly on memory-constrained phones.
    canvas.width = 1;
    canvas.height = 1;
    source.src = '';
  }
};

const QR_IMAGE_PROCESSING_CONCURRENCY = 5;
let activeQRImageProcessors = 0;
const qrImageProcessingWaiters: Array<() => void> = [];

const acquireQRImageProcessingSlot = async (): Promise<void> => {
  if (activeQRImageProcessors < QR_IMAGE_PROCESSING_CONCURRENCY) {
    activeQRImageProcessors++;
    return;
  }
  await new Promise<void>(resolve => qrImageProcessingWaiters.push(resolve));
};

const releaseQRImageProcessingSlot = (): void => {
  const next = qrImageProcessingWaiters.shift();
  if (next) {
    next();
    return;
  }
  activeQRImageProcessors--;
};

const prepareQRImageQueued = async (file: File): Promise<File> => {
  await acquireQRImageProcessingSlot();
  try {
    return await prepareQRImage(file);
  } finally {
    releaseQRImageProcessingSlot();
  }
};

export const uploadFiles = async (files: File[], qrName?: string): Promise<string[]> => {
  if (!qrName) {
    return uploadFilesViaBackend(files);
  }
  return Promise.all(files.map(async file => {
    try {
      // Bound compression concurrency; direct S3 PUTs may also run concurrently.
      const prepared = await prepareQRImageQueued(file);
      return await uploadDirectlyToS3(prepared, qrName, 'image');
    } catch (error) {
      console.warn('Direct QR image upload failed; using backend fallback.', error);
      const urls = await uploadFilesViaBackend([file], qrName);
      return urls[0];
    }
  }));
};

const uploadVoiceRecordingViaBackend = async (file: File, qrName: string): Promise<string> => {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('qrName', qrName);
  const response = await api.post('/api/upload/voice', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return response.data.url as string;
};

export const uploadVoiceRecording = async (file: File, qrName: string): Promise<string> => {
  try {
    return await uploadDirectlyToS3(file, qrName, 'voice');
  } catch (error) {
    console.warn('Direct QR voice upload failed; using backend fallback.', error);
    return uploadVoiceRecordingViaBackend(file, qrName);
  }
};

// Music extraction
export const extractMusic = async (
  url: string,
  qrName?: string,
): Promise<{ url: string; previewUrl: string }> => {
  const response = await api.post('/api/music/extract', { url, qrName });
  const resolved = response.data.url as string;
  return { url: resolved, previewUrl: (response.data.previewUrl as string) || resolved };
};

// Metadata / config
export const getMetadata = async (): Promise<Record<string, string>> => {
  const response = await api.get('/api/metadata');
  return response.data.config as Record<string, string>;
};

// Payments
export const createPayment = async (orderId: number) => {
  const response = await api.post('/api/payments', { orderId });
  return response.data;
};

export const getPaymentStatus = async (orderId: number) => {
  const response = await api.get(`/api/payments/order/${orderId}`);
  return response.data;
};

export const getPaymentByQrName = async (qrName: string) => {
  const response = await api.get(`/api/payments/qr/${qrName}`);
  return response.data;
};

export interface ProductVariant {
  id: number;
  name: string;
  price: number;
  discount_price: number | null;
  discount_from: string | null;
  discount_to: string | null;
  image: string | null;
  sort_order: number;
}

export interface Product {
  id: number;
  name: string;
  description: string | null;
  price: number;
  images: string[];
  thumbnail_url: string | null;
  video_url: string | null;
  type: 'thiep' | 'khung_anh' | 'so_scrapbook' | 'khac' | 'set-qua-tang' | 'in_anh';
  categories: { id: number; name: string }[];
  is_active: boolean;
  is_best_seller: boolean;
  tiktok_url: string | null;
  instagram_url: string | null;
  discount_price: number | null;
  discount_from: string | null;
  discount_to: string | null;
  max_upload_images: number;
  /** Total units sold (auto + admin). */
  sold_count?: number;
  /** Rolling average from verified purchase reviews; null when there are no reviews. */
  average_rating?: number | null;
  review_count?: number;
  created_at: string;
  variants?: ProductVariant[];
  /** Listing-only variant prices, used to show lowest–highest outside the product page. */
  variant_prices?: Array<Pick<ProductVariant, 'price' | 'discount_price' | 'discount_from' | 'discount_to'>>;
}

export interface ProductReview {
  id: number;
  rating: number;
  comment: string;
  created_at: string;
  customer_name: string;
  invoice_number: string;
  /** Variant label from order JSON or resolved server-side from `variant_id`. */
  variant_name?: string | null;
  /** Order line variant id when JSON omitted `variant_name` (client omitempty). */
  variant_id?: number | null;
}

export interface ProductReviewsPage {
  reviews: ProductReview[];
  total: number;
  page: number;
  limit: number;
}

export interface ProductFilters {
  type?: 'thiep' | 'khung_anh' | 'so_scrapbook' | 'khac' | 'set-qua-tang' | 'in_anh';
  category_ids?: string; // comma-separated ids, e.g. "1,2,3"
  min_price?: number;
  max_price?: number;
  sort?: 'default' | 'newest' | 'price_asc' | 'price_desc';
  /** Title-only search (backend `q`). */
  q?: string;
  page?: number;
  limit?: number;
}

export interface ProductsPage {
  products: Product[];
  total: number;
  page: number;
  limit: number;
}

export const getProducts = async (filters: ProductFilters = {}): Promise<ProductsPage> => {
  const params: Record<string, string | number> = {};
  if (filters.type)         params.type         = filters.type;
  if (filters.category_ids) params.category_ids = filters.category_ids;
  if (filters.min_price != null && filters.min_price !== 0) params.min_price = filters.min_price;
  if (filters.max_price != null) params.max_price = filters.max_price;
  if (filters.sort && filters.sort !== 'default') params.sort = filters.sort;
  if (filters.q?.trim()) params.q = filters.q.trim();
  if (filters.page  != null) params.page  = filters.page;
  if (filters.limit != null) params.limit = filters.limit;
  const response = await api.get<{ success: boolean } & ProductsPage>('/api/products', { params });
  return {
    products:  response.data.products ?? [],
    total:     response.data.total    ?? 0,
    page:      response.data.page     ?? 1,
    limit:     response.data.limit    ?? 12,
  };
};

export const getProductById = async (id: number): Promise<Product> => {
  const response = await api.get<{ success: boolean; product: Product }>(`/api/products/${id}`);
  return response.data.product;
};

export const getProductReviews = async (
  productId: number,
  opts: { page?: number; limit?: number } = {},
): Promise<ProductReviewsPage> => {
  const page = opts.page ?? 1;
  const limit = opts.limit ?? 10;
  const response = await api.get<{ success: boolean } & ProductReviewsPage>(
    `/api/products/${productId}/reviews`,
    { params: { page, limit } },
  );
  return {
    reviews: response.data.reviews ?? [],
    total: response.data.total ?? 0,
    page: response.data.page ?? page,
    limit: response.data.limit ?? limit,
  };
};

export const createProductReview = async (
  productId: number,
  body: { invoice_number: string; rating: number; comment: string },
): Promise<void> => {
  try {
    await api.post(`/api/products/${productId}/reviews`, body);
  } catch (e) {
    if (axios.isAxiosError(e) && e.response?.data && typeof (e.response.data as { error?: unknown }).error === 'string') {
      throw new Error((e.response.data as { error: string }).error);
    }
    throw e instanceof Error ? e : new Error('Không gửi được đánh giá');
  }
};

export const getFeaturedProducts = async (): Promise<Product[]> => {
  const response = await api.get<{ success: boolean; products: Product[] }>(
    '/api/products/featured-on-home',
  );
  return response.data.products ?? [];
};

export interface Category {
  id: number;
  name: string;
  /** Best-selling active product's thumbnail for this category; null when empty. */
  cover_image_url: string | null;
  product_count: number;
}

export const getCategories = async (type?: string, productType?: string): Promise<Category[]> => {
  const params: Record<string, string> = {};
  if (type) params.type = type;
  if (productType) params.product_type = productType;
  const response = await api.get<{ success: boolean; categories: Category[] }>('/api/categories', { params });
  return response.data.categories ?? [];
};

export const getCategoryById = async (id: number | string): Promise<Category> => {
  const response = await api.get<{ success: boolean; category: Category }>(`/api/categories/${id}`);
  return response.data.category;
};

export interface Testimonial {
  id: number;
  image_url: string;
  reviewer_name: string | null;
  caption: string | null;
  is_featured: boolean;
  is_featured_on_home: boolean;
}

export const getTestimonials = async (): Promise<Testimonial[]> => {
  const response = await api.get<{ success: boolean; testimonials: Testimonial[] }>('/api/testimonials');
  return response.data.testimonials ?? [];
};

export interface TestimonialsPage {
  testimonials: Testimonial[];
  total:        number;
  page:         number;
  page_size:    number;
  total_pages:  number;
}

export const getTestimonialsPaginated = async (
  params: { page: number; page_size?: number },
): Promise<TestimonialsPage> => {
  const response = await api.get<{
    success: boolean;
    testimonials: Testimonial[];
    total: number;
    page: number;
    page_size: number;
    total_pages: number;
  }>('/api/testimonials', { params });
  return {
    testimonials: response.data.testimonials ?? [],
    total:        response.data.total       ?? 0,
    page:         response.data.page        ?? params.page,
    page_size:    response.data.page_size   ?? params.page_size ?? 12,
    total_pages:  response.data.total_pages ?? 1,
  };
};

export interface Banner {
  id: number;
  image_url: string;
  link_url: string | null;
  alt_text: string | null;
}

export const getBanners = async (): Promise<Banner[]> => {
  const response = await api.get<{ success: boolean; banners: Banner[] }>('/api/banners');
  return response.data.banners ?? [];
};

export interface HeroShot {
  slot: 0 | 1 | 2;
  image_url: string | null;
  caption:   string | null;
}

export const getHeroShots = async (): Promise<HeroShot[]> => {
  const response = await api.get<{ success: boolean; hero_shots: HeroShot[] }>('/api/hero-shots');
  return response.data.hero_shots ?? [];
};


export interface CartItem {
  product_id:   number;
  product_name: string;
  variant_id?:   number | null;
  variant_name?: string | null;
  quantity:     number;
  unit_price:   number;
  image_urls:   string[];
  note:         string;
}

export interface CreateProductOrderPayload {
  cart_session_id:  string;
  customer_name:    string;
  customer_phone:   string;
  customer_email?:  string;
  customer_address: string;
  items:            CartItem[];
  payment_method?:  'bank_transfer' | 'cod';
}

export interface ProductOrderResult {
  success:         boolean;
  order_id:        number;
  invoice_number?: string;
  shipping_fee?:   number;
  total_amount?:   number;
  already_paid?:   boolean;
  payment_method?: string;
  cod_fee?:        number;
}

export const createProductOrder = async (
  payload: CreateProductOrderPayload,
): Promise<ProductOrderResult> => {
  const response = await api.post<ProductOrderResult>('/api/product-orders', payload);
  return response.data;
};

export const getProductOrder = async (id: number) => {
  const response = await api.get(`/api/product-orders/${id}`);
  return response.data;
};

export interface ProductCheckoutFields {
  success:        boolean;
  action_url:     string;
  ordered_fields: { name: string; value: string }[];
}

export const createProductCheckout = async (orderId: number): Promise<ProductCheckoutFields> => {
  const response = await api.post<ProductCheckoutFields>('/api/payments/product-checkout', { orderId });
  return response.data;
};

export interface ProductPaymentResponse {
  success: boolean;
  order: {
    id:            number;
    invoiceNumber: string;
    totalAmount:   number;
    paymentStatus: string;
  };
  payment: {
    qrUrl:           string;
    amount:          number;
    paymentCode:     string;
    status:          string;
    accountNo:       string;
    accountName:     string;
    bank:            string;
    payment_method?: string;
    cod_fee?:        number;
  };
}

export const getProductPayment = async (orderId: number): Promise<ProductPaymentResponse> => {
  const response = await api.get<ProductPaymentResponse>(`/api/payments/product/${orderId}`);
  return response.data;
};

export const uploadProductImages = async (files: File[], sessionId: string): Promise<string[]> => {
  const formData = new FormData();
  files.forEach(f => formData.append('files', f));
  const response = await api.post(
    `/api/upload?prefix=product-orders/temp/${sessionId}`,
    formData,
    { headers: { 'Content-Type': 'multipart/form-data' } },
  );
  return response.data.urls as string[];
};

export interface TrackOrderResult {
  success: boolean;
  type: 'product' | 'qr';
  order: {
    invoice_number: string;
    customer_name: string;
    payment_status: string;
    fulfillment_status: string;
    fulfillment_label: string;
    tracking_code: string;
    shipping_carrier: string;
    shipping_fee?: number;
    total_amount: number;
    created_at: string;
    items: CartItem[];
  };
}

export const trackOrder = async (code: string): Promise<TrackOrderResult> => {
  const response = await api.get('/api/orders/track', { params: { code } });
  return response.data as TrackOrderResult;
};

export interface SpxTrackingEvent {
  time: string;
  date: string;
  description: string;
  milestone: number;
}

export interface SpxMilestone {
  key: string;
  label: string;
  done: boolean;
}

export interface SpxTrackingInfo {
  spx_tn: string;
  status: string;
  status_group: string;
  delivery_date: string | null;
  milestones: SpxMilestone[];
  events: SpxTrackingEvent[];
}

export const fetchSpxTracking = async (spxTn: string): Promise<SpxTrackingInfo> => {
  const response = await api.get('/api/orders/spx-tracking', { params: { spx_tn: spxTn } });
  if (!response.data.success) throw new Error('not_spx');
  return response.data.tracking as SpxTrackingInfo;
};

export default api;

