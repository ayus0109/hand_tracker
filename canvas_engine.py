"""
Canvas and drawing engine for the Virtual Whiteboard.
Handles freehand pen strokes, highlighters, erasers, geometric shapes,
live previews, smart shape snapping, presenter tools (Laser, Spotlight),
and a multi-level undo/redo stack.
"""

import math
import time
import cv2
import numpy as np

import config
from config import CanvasMode, ToolType


class CanvasEngine:
    """Manages digital drawing layers, strokes, shapes, and presenter tools."""

    def __init__(self, width=config.DEFAULT_WIDTH, height=config.DEFAULT_HEIGHT):
        self.width = width
        self.height = height

        # RGBA canvas: BGR color + Alpha channel (0 = transparent, 255 = drawn)
        self.canvas = np.zeros((self.height, self.width, 4), dtype=np.uint8)

        # Drawing state
        self.active_tool = ToolType.PEN
        self.active_color_name = config.DEFAULT_COLOR_NAME
        self.active_color_bgr = config.COLORS[self.active_color_name]
        self.brush_size = config.BRUSH_SIZES[config.DEFAULT_BRUSH_SIZE_NAME]
        self.eraser_radius = config.ERASER_SIZES[config.DEFAULT_ERASER_SIZE_NAME]
        self.canvas_mode = CanvasMode.CAMERA_OVERLAY

        # Stroke tracking
        self.prev_point = None
        self.shape_start_point = None
        self.is_drawing_shape = False
        self.current_stroke_points = []

        # Smart features
        self.auto_shape_snap = config.AUTO_SHAPE_SNAP_DEFAULT
        self.last_snapped_shape = None

        # Presenter tools
        self.laser_points = []  # [(x, y, timestamp)]
        self.spotlight_radius = config.SPOTLIGHT_RADIUS

        # Undo / Redo history
        self.undo_stack = []
        self.redo_stack = []
        self.stroke_in_progress = False

    def push_undo_state(self):
        """Saves current canvas state to undo history before making changes."""
        if len(self.undo_stack) >= config.MAX_HISTORY_STATES:
            self.undo_stack.pop(0)
        self.undo_stack.append(self.canvas.copy())
        self.redo_stack.clear()

    def undo(self):
        """Restores the previous canvas state."""
        if not self.undo_stack:
            return False
        self.redo_stack.append(self.canvas.copy())
        self.canvas = self.undo_stack.pop()
        self.prev_point = None
        self.shape_start_point = None
        self.current_stroke_points.clear()
        return True

    def redo(self):
        """Restores the forward canvas state."""
        if not self.redo_stack:
            return False
        self.undo_stack.append(self.canvas.copy())
        self.canvas = self.redo_stack.pop()
        self.prev_point = None
        self.shape_start_point = None
        self.current_stroke_points.clear()
        return True

    def clear(self):
        """Wipes the canvas completely, saving to undo history."""
        self.push_undo_state()
        self.canvas = np.zeros((self.height, self.width, 4), dtype=np.uint8)
        self.prev_point = None
        self.shape_start_point = None
        self.stroke_in_progress = False
        self.current_stroke_points.clear()

    def set_tool(self, tool_type):
        """Switches active tool and resets active stroke."""
        self.active_tool = tool_type
        self.prev_point = None
        self.shape_start_point = None
        self.current_stroke_points.clear()

    def set_color(self, color_name):
        """Updates active drawing color."""
        if color_name in config.COLORS:
            self.active_color_name = color_name
            self.active_color_bgr = config.COLORS[color_name]

    def set_brush_size(self, size_name_or_val):
        """Updates brush stroke size."""
        if isinstance(size_name_or_val, str) and size_name_or_val in config.BRUSH_SIZES:
            self.brush_size = config.BRUSH_SIZES[size_name_or_val]
        elif isinstance(size_name_or_val, (int, float)):
            self.brush_size = int(size_name_or_val)

    def set_eraser_size(self, size_name_or_val):
        """Updates eraser radius."""
        if isinstance(size_name_or_val, str) and size_name_or_val in config.ERASER_SIZES:
            self.eraser_radius = config.ERASER_SIZES[size_name_or_val]
        elif isinstance(size_name_or_val, (int, float)):
            self.eraser_radius = int(size_name_or_val)

    def process_point(self, curr_point, gesture):
        """
        Receives smoothed fingertip point and active gesture, updating canvas.
        Handles stroke initiation, continuation, laser recording, and termination.
        """
        if curr_point is None:
            self.finish_stroke()
            return

        x, y = curr_point

        # 1. Presenter Laser Pointer (does not write to permanent canvas)
        if self.active_tool == ToolType.LASER:
            self.laser_points.append((x, y, time.time()))
            return

        # 2. Presenter Spotlight Mode (no permanent stroke)
        if self.active_tool == ToolType.SPOTLIGHT:
            return

        # 3. Quick Gesture Eraser (Open Palm or 3+ fingers)
        if gesture == "ERASER" or self.active_tool == ToolType.ERASER:
            if not self.stroke_in_progress:
                self.push_undo_state()
                self.stroke_in_progress = True

            radius = self.eraser_radius * 2 if gesture == "ERASER" else self.eraser_radius
            self._erase_at(x, y, radius)
            self.prev_point = (x, y)
            return

        # 4. Freehand Pen & Highlighter
        if gesture == "DRAW":
            if self.active_tool in (ToolType.PEN, ToolType.HIGHLIGHTER):
                if not self.stroke_in_progress:
                    self.push_undo_state()
                    self.stroke_in_progress = True
                    self.current_stroke_points = [(x, y)]

                if self.prev_point is None:
                    self.prev_point = (x, y)

                if self.active_tool == ToolType.PEN:
                    self._draw_pen_segment(self.prev_point, (x, y))
                    self.current_stroke_points.append((x, y))
                elif self.active_tool == ToolType.HIGHLIGHTER:
                    self._draw_highlighter_segment(self.prev_point, (x, y))

                self.prev_point = (x, y)

            # 5. Shape Tools: Line, Rectangle, Circle, Arrow
            elif self.active_tool in (ToolType.LINE, ToolType.RECTANGLE, ToolType.CIRCLE, ToolType.ARROW):
                if not self.is_drawing_shape:
                    self.shape_start_point = (x, y)
                    self.is_drawing_shape = True
                self.prev_point = (x, y)
        else:
            # Gesture is SELECT, PINCH, HOVER, or NONE -> finalize active stroke
            self.finish_stroke()

    def finish_stroke(self):
        """Finalizes any active stroke, checks for auto-shape snapping, or commits shape."""
        # Check for smart shape snapping if drawing in Pen mode
        if self.stroke_in_progress and self.auto_shape_snap and self.active_tool == ToolType.PEN:
            snapped, shape_name = self._detect_and_snap_shape(self.current_stroke_points)
            if snapped:
                self.last_snapped_shape = shape_name

        self.current_stroke_points.clear()

        # Commit manual shape tool if active
        if self.is_drawing_shape and self.shape_start_point and self.prev_point:
            self.push_undo_state()
            self._commit_shape(self.shape_start_point, self.prev_point, self.active_tool)
            self.is_drawing_shape = False
            self.shape_start_point = None

        self.prev_point = None
        self.stroke_in_progress = False

    def _draw_pen_segment(self, pt1, pt2):
        """Draws solid anti-aliased segment with rounded caps onto canvas."""
        b, g, r = self.active_color_bgr
        color_rgba = (b, g, r, 255)
        cv2.line(self.canvas, pt1, pt2, color_rgba, self.brush_size, cv2.LINE_AA)
        radius = max(1, self.brush_size // 2)
        cv2.circle(self.canvas, pt2, radius, color_rgba, -1, cv2.LINE_AA)

    def _draw_highlighter_segment(self, pt1, pt2):
        """Draws translucent highlighter stroke with alpha blending."""
        b, g, r = self.active_color_bgr
        color_rgba = (b, g, r, 90)
        thick_size = self.brush_size * 2 + 6

        overlay = np.zeros_like(self.canvas)
        cv2.line(overlay, pt1, pt2, color_rgba, thick_size, cv2.LINE_AA)
        cv2.circle(overlay, pt2, thick_size // 2, color_rgba, -1, cv2.LINE_AA)

        mask = overlay[:, :, 3] > 0
        self.canvas[mask] = overlay[mask]

    def _erase_at(self, x, y, radius):
        """Clears circular area on canvas back to transparent."""
        cv2.circle(self.canvas, (x, y), radius, (0, 0, 0, 0), -1, cv2.LINE_AA)

    def _commit_shape(self, start_pt, end_pt, tool_type):
        """Bakes geometric shape into canvas."""
        b, g, r = self.active_color_bgr
        color_rgba = (b, g, r, 255)
        thickness = self.brush_size

        if tool_type == ToolType.LINE:
            cv2.line(self.canvas, start_pt, end_pt, color_rgba, thickness, cv2.LINE_AA)

        elif tool_type == ToolType.RECTANGLE:
            cv2.rectangle(self.canvas, start_pt, end_pt, color_rgba, thickness, cv2.LINE_AA)

        elif tool_type == ToolType.CIRCLE:
            radius = int(math.hypot(end_pt[0] - start_pt[0], end_pt[1] - start_pt[1]))
            if radius > 2:
                cv2.circle(self.canvas, start_pt, radius, color_rgba, thickness, cv2.LINE_AA)

        elif tool_type == ToolType.ARROW:
            self._draw_arrow(self.canvas, start_pt, end_pt, color_rgba, thickness)

    def _draw_arrow(self, target_img, start_pt, end_pt, color, thickness):
        """Draws an anti-aliased arrow from start_pt to end_pt."""
        dx = end_pt[0] - start_pt[0]
        dy = end_pt[1] - start_pt[1]
        length = math.hypot(dx, dy)
        if length < 5:
            return

        cv2.line(target_img, start_pt, end_pt, color, thickness, cv2.LINE_AA)
        arrow_size = min(35, max(15, thickness * 3))
        angle = math.atan2(dy, dx)
        wing1 = (
            int(end_pt[0] - arrow_size * math.cos(angle - math.pi / 6)),
            int(end_pt[1] - arrow_size * math.sin(angle - math.pi / 6))
        )
        wing2 = (
            int(end_pt[0] - arrow_size * math.cos(angle + math.pi / 6)),
            int(end_pt[1] - arrow_size * math.sin(angle + math.pi / 6))
        )
        cv2.line(target_img, end_pt, wing1, color, thickness, cv2.LINE_AA)
        cv2.line(target_img, end_pt, wing2, color, thickness, cv2.LINE_AA)

    def _detect_and_snap_shape(self, stroke_pts):
        """
        Analyzes freehand stroke points and snaps to clean geometry if shape detected.
        Detects: Straight Line, Circle/Ellipse, Rectangle, Triangle.
        Returns: (detected: bool, shape_name: str or None)
        """
        if len(stroke_pts) < 14:
            return False, None

        pts = np.array(stroke_pts, dtype=np.int32)
        start_pt = stroke_pts[0]
        end_pt = stroke_pts[-1]

        diffs = pts[1:] - pts[:-1]
        segment_lengths = np.sqrt(np.sum(diffs ** 2, axis=1))
        total_path_len = np.sum(segment_lengths)
        direct_dist = math.hypot(end_pt[0] - start_pt[0], end_pt[1] - start_pt[1])

        if total_path_len < 35:
            return False, None

        linearity = direct_dist / total_path_len

        # Case A: Straight Line (high linearity)
        if linearity > 0.88 and direct_dist > 45:
            if self.undo_stack:
                self.canvas = self.undo_stack[-1].copy()
            self._commit_shape(start_pt, end_pt, ToolType.LINE)
            return True, "Straight Line"

        # Case B: Closed Loop (start & end points are near each other)
        is_closed = (direct_dist < 0.28 * total_path_len) or (direct_dist < 55)
        if is_closed:
            contour = pts.reshape((-1, 1, 2))
            area = cv2.contourArea(contour)
            perimeter = cv2.arcLength(contour, True)

            if perimeter > 45 and area > 120:
                circularity = (4.0 * math.pi * area) / (perimeter * perimeter)

                # Circle / Ellipse
                if circularity >= 0.65:
                    (cx, cy), radius = cv2.minEnclosingCircle(contour)
                    if self.undo_stack:
                        self.canvas = self.undo_stack[-1].copy()
                    center_pt = (int(cx), int(cy))
                    cv2.circle(self.canvas, center_pt, int(radius), (*self.active_color_bgr, 255), self.brush_size, cv2.LINE_AA)
                    return True, "Circle"

                # Polygon approximation
                epsilon = 0.045 * perimeter
                approx = cv2.approxPolyDP(contour, epsilon, True)
                num_vertices = len(approx)

                # Triangle
                if num_vertices == 3:
                    if self.undo_stack:
                        self.canvas = self.undo_stack[-1].copy()
                    tri_pts = approx.reshape((-1, 2))
                    for i in range(3):
                        p1 = tuple(tri_pts[i])
                        p2 = tuple(tri_pts[(i + 1) % 3])
                        cv2.line(self.canvas, p1, p2, (*self.active_color_bgr, 255), self.brush_size, cv2.LINE_AA)
                    return True, "Triangle"

                # Rectangle / Square
                elif num_vertices == 4:
                    if self.undo_stack:
                        self.canvas = self.undo_stack[-1].copy()
                    rect_x, rect_y, rect_w, rect_h = cv2.boundingRect(contour)
                    cv2.rectangle(
                        self.canvas,
                        (rect_x, rect_y),
                        (rect_x + rect_w, rect_y + rect_h),
                        (*self.active_color_bgr, 255),
                        self.brush_size,
                        cv2.LINE_AA
                    )
                    return True, "Rectangle"

        return False, None

    def render_laser(self, display_frame):
        """Renders dynamic fading laser trail and tip particle glow."""
        now = time.time()
        self.laser_points = [p for p in self.laser_points if now - p[2] <= config.LASER_DECAY_SECONDS]
        if len(self.laser_points) < 2:
            return display_frame

        pts = self.laser_points
        n = len(pts)
        laser_overlay = display_frame.copy()

        for i in range(n - 1):
            pt1 = (pts[i][0], pts[i][1])
            pt2 = (pts[i + 1][0], pts[i + 1][1])
            age = now - pts[i + 1][2]
            progress = max(0.0, 1.0 - (age / config.LASER_DECAY_SECONDS))

            thickness = max(2, int(8 * progress))
            # Glowing laser core (warm ruby / vibrant coral red)
            cv2.line(laser_overlay, pt1, pt2, (80, 100, 255), thickness + 4, cv2.LINE_AA)
            cv2.line(laser_overlay, pt1, pt2, (220, 230, 255), max(1, thickness - 2), cv2.LINE_AA)

        # Tip flare
        tip = (pts[-1][0], pts[-1][1])
        cv2.circle(laser_overlay, tip, 8, (120, 140, 255), -1, cv2.LINE_AA)
        cv2.circle(laser_overlay, tip, 4, (255, 255, 255), -1, cv2.LINE_AA)

        cv2.addWeighted(laser_overlay, 0.85, display_frame, 0.15, 0, display_frame)
        return display_frame

    def render_spotlight(self, display_frame, cursor_pt):
        """Dims everything except an illuminated radial spotlight on the cursor."""
        if cursor_pt is None:
            return display_frame

        cx, cy = cursor_pt
        h, w = display_frame.shape[:2]
        radius = config.SPOTLIGHT_RADIUS

        mask = np.zeros((h, w), dtype=np.float32)
        cv2.circle(mask, (cx, cy), radius, 1.0, -1, cv2.LINE_AA)
        mask = cv2.GaussianBlur(mask, (71, 71), 25)

        dimmed = (display_frame.astype(np.float32) * 0.25).astype(np.uint8)
        mask_3ch = np.dstack([mask, mask, mask])

        spotlight_frame = (
            mask_3ch * display_frame.astype(np.float32) + (1.0 - mask_3ch) * dimmed.astype(np.float32)
        ).astype(np.uint8)

        # Subtle golden spotlight border ring
        cv2.circle(spotlight_frame, (cx, cy), radius, (0, 220, 255), 2, cv2.LINE_AA)
        return spotlight_frame

    def render_preview(self, frame_bgr):
        """Renders live shape ghost preview onto display frame while user is dragging."""
        if not self.is_drawing_shape or not self.shape_start_point or not self.prev_point:
            return frame_bgr

        preview = frame_bgr.copy()
        color = self.active_color_bgr
        thickness = self.brush_size
        start_pt = self.shape_start_point
        end_pt = self.prev_point

        if self.active_tool == ToolType.LINE:
            cv2.line(preview, start_pt, end_pt, color, thickness, cv2.LINE_AA)

        elif self.active_tool == ToolType.RECTANGLE:
            cv2.rectangle(preview, start_pt, end_pt, color, thickness, cv2.LINE_AA)

        elif self.active_tool == ToolType.CIRCLE:
            radius = int(math.hypot(end_pt[0] - start_pt[0], end_pt[1] - start_pt[1]))
            if radius > 2:
                cv2.circle(preview, start_pt, radius, color, thickness, cv2.LINE_AA)

        elif self.active_tool == ToolType.ARROW:
            self._draw_arrow(preview, start_pt, end_pt, color, thickness)

        return cv2.addWeighted(preview, 0.85, frame_bgr, 0.15, 0)

    def composite_frame(self, camera_frame_bgr, mode=None):
        """
        Composites canvas drawings onto the chosen background mode:
        - CAMERA_OVERLAY: Draws directly over mirrored camera feed.
        - WHITEBOARD: Pure crisp off-white digital whiteboard background.
        - BLACKBOARD: Modern dark slate chalkboard background.
        """
        mode = mode or self.canvas_mode
        h, w = camera_frame_bgr.shape[:2]

        if mode == CanvasMode.WHITEBOARD:
            base_frame = np.full((h, w, 3), 250, dtype=np.uint8)
        elif mode == CanvasMode.BLACKBOARD:
            base_frame = np.full((h, w, 3), (30, 26, 24), dtype=np.uint8)
        else:
            base_frame = camera_frame_bgr.copy()

        canvas_bgr = self.canvas[:, :, :3]
        alpha = self.canvas[:, :, 3] / 255.0

        for c in range(3):
            base_frame[:, :, c] = (
                alpha * canvas_bgr[:, :, c] + (1.0 - alpha) * base_frame[:, :, c]
            ).astype(np.uint8)

        return base_frame

    def get_clean_export_image(self, mode=None):
        """Produces a crisp full-resolution export image (without camera artifacts)."""
        mode = mode or self.canvas_mode
        if mode in (CanvasMode.CAMERA_OVERLAY, CanvasMode.WHITEBOARD):
            bg_color = (252, 250, 248)  # Clean off-white
        else:
            bg_color = (30, 26, 24)      # Dark slate chalkboard

        export_img = np.full((self.height, self.width, 3), bg_color, dtype=np.uint8)
        canvas_bgr = self.canvas[:, :, :3]
        alpha = self.canvas[:, :, 3] / 255.0

        for c in range(3):
            export_img[:, :, c] = (
                alpha * canvas_bgr[:, :, c] + (1.0 - alpha) * export_img[:, :, c]
            ).astype(np.uint8)

        return export_img
