use std::path::Path;
use tract_onnx::prelude::*;

const YUNET_INPUT_SIZE: u32 = 640;
const YUNET_STRIDES: [u32; 3] = [8, 16, 32];

pub struct FaceDetector {
    model: SimplePlan<TypedFact, Box<dyn TypedOp>, Graph<TypedFact, Box<dyn TypedOp>>>,
}

impl FaceDetector {
    pub fn new(model_path: &Path) -> Result<Self, String> {
        let size = YUNET_INPUT_SIZE as usize;
        let model = tract_onnx::onnx()
            .model_for_path(model_path)
            .map_err(|e| format!("Failed to load ONNX model: {e:#}"))?
            .with_input_fact(0, f32::fact(&[1, 3, size, size]).into())
            .map_err(|e| format!("Failed to set input fact: {e:#}"))?
            .into_optimized()
            .map_err(|e| format!("Failed to optimize model: {e:#}"))?
            .into_runnable()
            .map_err(|e| format!("Failed to compile model: {e:#}"))?;

        Ok(Self { model })
    }

    // Return the highest-scoring face as (x, y, width, height) in frame coordinates.
    pub fn detect_face(&self, rgb_frame: &[u8], frame_w: u32, frame_h: u32) -> Option<(f32, f32, f32, f32)> {
        let input_tensor = self.prepare_input(rgb_frame, frame_w, frame_h);
        let outputs = self.model.run(tvec!(input_tensor.into())).ok()?;
        let scale_x = frame_w as f32 / YUNET_INPUT_SIZE as f32;
        let scale_y = frame_h as f32 / YUNET_INPUT_SIZE as f32;
        let mut best_face = None;
        let mut best_score = 0.5;

        // YuNet exports classification, objectness, boxes, and landmarks in stride order.
        let stride_count = YUNET_STRIDES.len();
        for (head, stride) in YUNET_STRIDES.into_iter().enumerate() {
            let cols = (YUNET_INPUT_SIZE / stride) as usize;
            let cells = cols * cols;
            let classes = outputs.get(head)?.as_slice::<f32>().ok()?;
            let objects = outputs.get(head + stride_count)?.as_slice::<f32>().ok()?;
            let boxes = outputs.get(head + 2 * stride_count)?.as_slice::<f32>().ok()?;
            if classes.len() != cells || objects.len() != cells || boxes.len() != cells * 4 {
                return None;
            }

            for (index, bbox) in boxes.chunks_exact(4).enumerate() {
                let score = (classes[index].clamp(0.0, 1.0) * objects[index].clamp(0.0, 1.0)).sqrt();
                if !score.is_finite() || score <= best_score {
                    continue;
                }

                let stride = stride as f32;
                let center_x = ((index % cols) as f32 + bbox[0]) * stride;
                let center_y = ((index / cols) as f32 + bbox[1]) * stride;
                let width = bbox[2].exp() * stride;
                let height = bbox[3].exp() * stride;
                best_face = Some((
                    (center_x - width / 2.0) * scale_x,
                    (center_y - height / 2.0) * scale_y,
                    width * scale_x,
                    height * scale_y,
                ));
                best_score = score;
            }
        }

        best_face
    }

    fn prepare_input(&self, rgb_frame: &[u8], src_w: u32, src_h: u32) -> Tensor {
        let dest_w = YUNET_INPUT_SIZE;
        let dest_h = YUNET_INPUT_SIZE;
        let mut tensor_data = vec![0.0f32; (3 * dest_h * dest_w) as usize];
        
        let scale_x = src_w as f32 / dest_w as f32;
        let scale_y = src_h as f32 / dest_h as f32;
        
        for dy in 0..dest_h {
            let sy = ((dy as f32 * scale_y) as u32).min(src_h - 1);
            for dx in 0..dest_w {
                let sx = ((dx as f32 * scale_x) as u32).min(src_w - 1);
                
                let src_idx = ((sy * src_w + sx) * 3) as usize;
                
                let r = rgb_frame[src_idx] as f32;
                let g = rgb_frame[src_idx + 1] as f32;
                let b = rgb_frame[src_idx + 2] as f32;
                
                let c_stride = (dest_h * dest_w) as usize;
                let offset = (dy * dest_w + dx) as usize;
                
                // YuNet ONNX model expects BGR float32 format
                tensor_data[0 * c_stride + offset] = b;
                tensor_data[1 * c_stride + offset] = g;
                tensor_data[2 * c_stride + offset] = r;
            }
        }
        
        Tensor::from_shape(&[1, 3, dest_h as usize, dest_w as usize], &tensor_data).unwrap()
    }
}

pub struct POVTracker {
    pub current_x: f32,
    pub alpha: f32, // Smoothing factor (0.0 - 1.0), e.g. 0.05 for smooth cinematic panning
    pub default_x: f32,
    pub target_w: u32,
}

impl POVTracker {
    pub fn new(frame_w: u32, target_w: u32, alpha: f32) -> Self {
        let default_x = (frame_w as f32 - target_w as f32) / 2.0;
        
        Self {
            current_x: default_x,
            alpha,
            default_x,
            target_w,
        }
    }

    // Update tracker with detected face bounding box and return the smoothed X crop coordinate
    pub fn update(&mut self, face_box: Option<(f32, f32, f32, f32)>, frame_w: u32) -> u32 {
        let target_x = if let Some((fx, _, fw, _)) = face_box {
            // Target center X of the face
            let face_center = fx + (fw / 2.0);
            // Ideal crop X start so face is centered
            let ideal_x = face_center - (self.target_w as f32 / 2.0);
            // Clamp within video boundaries
            ideal_x.clamp(0.0, frame_w as f32 - self.target_w as f32)
        } else {
            // Smoothly pan back to default center
            self.default_x
        };
        
        // Exponential Moving Average
        self.current_x = self.alpha * target_x + (1.0 - self.alpha) * self.current_x;
        
        let final_x = self.current_x.round() as u32;
        // Ensure final crop start is even for ffmpeg compatibility
        if final_x % 2 != 0 {
            final_x.saturating_sub(1)
        } else {
            final_x
        }
    }
}
