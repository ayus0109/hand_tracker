"""
Hand tracking module using MediaPipe Tasks HandLandmarker.
Provides real-time hand landmark detection, adaptive jitter filtering,
finger status detection, and gesture classification.
"""

import math
import os
import time
import urllib.request
import cv2
import numpy as np
import mediapipe as mp
from mediapipe.tasks import python
from mediapipe.tasks.python import vision

import config


class HandTracker:
    """Detects hand landmarks and classifies gestures in real-time."""

    # Landmark indices for readability
    WRIST = 0
    THUMB_CMC = 1
    THUMB_MCP = 2
    THUMB_IP = 3
    THUMB_TIP = 4

    INDEX_MCP = 5
    INDEX_PIP = 6
    INDEX_DIP = 7
    INDEX_TIP = 8

    MIDDLE_MCP = 9
    MIDDLE_PIP = 10
    MIDDLE_DIP = 11
    MIDDLE_TIP = 12

    RING_MCP = 13
    RING_PIP = 14
    RING_DIP = 15
    RING_TIP = 16

    PINKY_MCP = 17
    PINKY_PIP = 18
    PINKY_DIP = 19
    PINKY_TIP = 20

    # Skeleton connection pairs for drawing
    CONNECTIONS = [
        # Thumb
        (0, 1), (1, 2), (2, 3), (3, 4),
        # Index
        (0, 5), (5, 6), (6, 7), (7, 8),
        # Middle
        (5, 9), (9, 10), (10, 11), (11, 12),
        # Ring
        (9, 13), (13, 14), (14, 15), (15, 16),
        # Pinky
        (13, 17), (17, 18), (18, 19), (19, 20),
        # Palm base
        (0, 17)
    ]

    def __init__(self, model_path=config.MODEL_PATH, num_hands=1, min_detection_confidence=0.7):
        self.model_path = model_path
        self._ensure_model_exists()

        base_options = python.BaseOptions(model_asset_path=self.model_path)
        options = vision.HandLandmarkerOptions(
            base_options=base_options,
            running_mode=vision.RunningMode.VIDEO,
            num_hands=num_hands,
            min_hand_detection_confidence=min_detection_confidence,
            min_hand_presence_confidence=min_detection_confidence,
            min_tracking_confidence=min_detection_confidence
        )
        self.detector = vision.HandLandmarker.create_from_options(options)

        # Float One Euro Filter state for index finger tip smoothing
        self.smooth_index_tip = None
        self.prev_raw_index = None
        self._tip_filter_state = None
        self._last_video_ts_ms = 0
        self.pinch_to_draw = config.PINCH_TO_DRAW_DEFAULT
        self.z_touch_enabled = False

    def _ensure_model_exists(self):
        """Downloads the model task file if not already present."""
        if not os.path.exists(self.model_path):
            os.makedirs(os.path.dirname(self.model_path), exist_ok=True)
            url = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task"
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=30) as response, open(self.model_path, "wb") as out_file:
                out_file.write(response.read())

    def find_hands(self, frame_bgr):
        """
        Processes a BGR frame and returns landmark coordinates and gesture data.
        Returns:
            dict containing:
                - 'detected': bool
                - 'landmarks': list of (x, y, z) in pixel coords (or None)
                - 'norm_landmarks': list of normalized landmarks
                - 'fingers_up': [thumb, index, middle, ring, pinky] as bools
                - 'gesture': 'DRAW', 'SELECT', 'ERASER', 'PINCH', 'FIST', 'HOVER', or 'NONE'
                - 'index_tip': (x, y) smoothed coordinates
                - 'thumb_tip': (x, y) coordinates
                - 'pinch_distance': float
                - 'z_depth': float (index tip relative to knuckle)
                - 'is_z_touching': bool
                - 'pinch_to_draw': bool
                - 'handedness': 'Left' or 'Right' (mirrored)
        """
        h, w, _ = frame_bgr.shape
        frame_rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)
        mp_image = mp.Image(image_format=mp.ImageFormat.SRGB, data=frame_rgb)

        now_ms = int(time.perf_counter() * 1000)
        ts_ms = max(self._last_video_ts_ms + 1, now_ms)
        self._last_video_ts_ms = ts_ms
        result = self.detector.detect_for_video(mp_image, ts_ms)

        if not result.hand_landmarks or len(result.hand_landmarks) == 0:
            self.smooth_index_tip = None
            self._tip_filter_state = None
            return {
                "detected": False,
                "landmarks": None,
                "norm_landmarks": None,
                "fingers_up": [False, False, False, False, False],
                "gesture": "NONE",
                "index_tip": None,
                "thumb_tip": None,
                "pinch_distance": 9999.0,
                "z_depth": 0.0,
                "is_z_touching": False,
                "pinch_to_draw": self.pinch_to_draw,
                "handedness": "Unknown"
            }

        # Take the primary hand detected
        hand_lms = result.hand_landmarks[0]
        handedness = "Right"
        if result.handedness and len(result.handedness) > 0:
            # MediaPipe handedness is for un-mirrored feed
            handedness = result.handedness[0][0].category_name

        # Convert to pixel space
        landmarks = []
        for lm in hand_lms:
            px = int(lm.x * w)
            py = int(lm.y * h)
            pz = lm.z * w
            landmarks.append((px, py, pz))

        # Determine which fingers are extended
        fingers_up = self._get_fingers_up(landmarks, hand_lms)

        # Raw tip positions
        raw_index_tip = (landmarks[self.INDEX_TIP][0], landmarks[self.INDEX_TIP][1])
        thumb_tip = (landmarks[self.THUMB_TIP][0], landmarks[self.THUMB_TIP][1])

        # Calculate distance between index tip and thumb tip (pinch distance)
        pinch_dist = math.hypot(raw_index_tip[0] - thumb_tip[0], raw_index_tip[1] - thumb_tip[1])

        # Calculate 3D Z-depth relative to MCP knuckle
        z_tip = hand_lms[self.INDEX_TIP].z
        z_mcp = hand_lms[self.INDEX_MCP].z
        delta_z = z_tip - z_mcp
        is_z_touching = delta_z <= config.Z_TOUCH_DELTA_THRESHOLD

        # Smooth index tip coordinates using adaptive EMA
        is_drawing_gesture = fingers_up[1] and not fingers_up[2]
        smooth_tip = self._smooth_coordinates(raw_index_tip, is_drawing_gesture)

        # Classify gesture with ergonomics support
        gesture = self._classify_gesture(fingers_up, pinch_dist, is_z_touching, landmarks)

        return {
            "detected": True,
            "landmarks": landmarks,
            "norm_landmarks": hand_lms,
            "fingers_up": fingers_up,
            "gesture": gesture,
            "index_tip": smooth_tip,
            "thumb_tip": thumb_tip,
            "pinch_distance": pinch_dist,
            "z_depth": delta_z,
            "is_z_touching": is_z_touching,
            "pinch_to_draw": self.pinch_to_draw,
            "handedness": handedness
        }

    def _get_fingers_up(self, lm, norm_lm):
        """
        Determines which of the 5 fingers are currently UP/extended.
        Returns: [thumb, index, middle, ring, pinky]
        """
        fingers = [False, False, False, False, False]

        # 1. Thumb extension test:
        thumb_tip = np.array([lm[self.THUMB_TIP][0], lm[self.THUMB_TIP][1]])
        thumb_ip = np.array([lm[self.THUMB_IP][0], lm[self.THUMB_IP][1]])
        pinky_mcp = np.array([lm[self.PINKY_MCP][0], lm[self.PINKY_MCP][1]])
        wrist = np.array([lm[self.WRIST][0], lm[self.WRIST][1]])

        dist_tip_pinky = np.linalg.norm(thumb_tip - pinky_mcp)
        dist_ip_pinky = np.linalg.norm(thumb_ip - pinky_mcp)
        dist_tip_wrist = np.linalg.norm(thumb_tip - wrist)
        dist_mcp_wrist = np.linalg.norm(np.array([lm[self.THUMB_MCP][0], lm[self.THUMB_MCP][1]]) - wrist)

        if dist_tip_pinky > dist_ip_pinky * 1.15 and dist_tip_wrist > dist_mcp_wrist * 1.1:
            fingers[0] = True

        # 2. Index Finger:
        if lm[self.INDEX_TIP][1] < lm[self.INDEX_PIP][1] and lm[self.INDEX_TIP][1] < lm[self.INDEX_DIP][1]:
            fingers[1] = True

        # 3. Middle Finger:
        if lm[self.MIDDLE_TIP][1] < lm[self.MIDDLE_PIP][1] and lm[self.MIDDLE_TIP][1] < lm[self.MIDDLE_DIP][1]:
            fingers[2] = True

        # 4. Ring Finger:
        if lm[self.RING_TIP][1] < lm[self.RING_PIP][1] and lm[self.RING_TIP][1] < lm[self.RING_DIP][1]:
            fingers[3] = True

        # 5. Pinky Finger:
        if lm[self.PINKY_TIP][1] < lm[self.PINKY_PIP][1] and lm[self.PINKY_TIP][1] < lm[self.PINKY_DIP][1]:
            fingers[4] = True

        return fingers

    def _classify_gesture(self, fingers_up, pinch_dist, is_z_touching=False, landmarks=None):
        """
        Translates finger states into high-level whiteboard gestures:
        Supports both natural index finger drawing and Apple Vision Pro pinch-to-draw.
        """
        thumb, index, middle, ring, pinky = fingers_up
        num_extended = sum(fingers_up)

        # 1. Quick Eraser: Open hand (4 or 5 fingers up) or Index+Middle+Ring up
        if num_extended >= 4 or (index and middle and ring and not pinky):
            return "ERASER"

        # 1b. Thumbs-up clear gesture (thumb up only, tip above knuckle/index MCP)
        if thumb and not index and not middle and not ring and not pinky:
            if landmarks is None or (
                landmarks[self.THUMB_TIP][1] < landmarks[self.THUMB_MCP][1]
                and landmarks[self.THUMB_TIP][1] < landmarks[self.INDEX_MCP][1]
            ):
                return "THUMBS_UP"

        # 2. Pinch-to-Draw Mode (Vision Pro style)
        if self.pinch_to_draw:
            if pinch_dist < config.PINCH_THRESHOLD:
                return "DRAW"
            else:
                return "SELECT"

        # 3. Standard Pinch Click
        if pinch_dist < config.PINCH_THRESHOLD:
            return "PINCH"

        # 4. Selection / Hover: Index and Middle UP, Ring & Pinky DOWN
        if index and middle and not ring and not pinky:
            return "SELECT"

        # 5. Drawing: Only Index UP
        if index and not middle and not ring and not pinky:
            if self.z_touch_enabled:
                return "DRAW" if is_z_touching else "HOVER"
            return "DRAW"

        # 6. Fist: All down
        if num_extended == 0:
            return "FIST"

        return "NONE"

    @staticmethod
    def _filter_alpha(cutoff, dt):
        tau = 1.0 / (2.0 * math.pi * cutoff)
        return 1.0 / (1.0 + tau / dt)

    def _smooth_coordinates(self, raw_point, is_drawing):
        """
        Applies a per-axis floating-point One Euro Filter with stationary micro-tremor
        suppression so slow writing stays smooth without lag during fast sweeps.
        """
        now = time.perf_counter()
        if self.smooth_index_tip is None or self._tip_filter_state is None:
            self._tip_filter_state = {
                "x": float(raw_point[0]),
                "y": float(raw_point[1]),
                "dx": 0.0,
                "dy": 0.0,
                "time": now,
            }
            self.smooth_index_tip = raw_point
            return raw_point

        st = self._tip_filter_state
        dt = min(0.1, max(0.004, now - st["time"]))
        st["time"] = now

        # Subtle stationary tremor deadband so hovering cursor does not jitter
        if math.hypot(raw_point[0] - st["x"], raw_point[1] - st["y"]) < 1.3:
            return self.smooth_index_tip

        min_cutoff = 1.3 if is_drawing else 2.2
        beta = 0.025 if is_drawing else 0.04
        a_d = self._filter_alpha(2.0, dt)

        for key, d_key, val in (("x", "dx", raw_point[0]), ("y", "dy", raw_point[1])):
            raw_vel = (float(val) - st[key]) / dt
            st[d_key] = a_d * raw_vel + (1.0 - a_d) * st[d_key]
            cutoff = min_cutoff + beta * abs(st[d_key])
            a_x = self._filter_alpha(cutoff, dt)
            st[key] = a_x * float(val) + (1.0 - a_x) * st[key]

        smooth_x = int(round(st["x"]))
        smooth_y = int(round(st["y"]))
        self.smooth_index_tip = (smooth_x, smooth_y)
        return self.smooth_index_tip

    def draw_hand_skeleton(self, frame_bgr, landmarks, draw_color=(0, 240, 255), joint_color=(255, 255, 255)):
        """Renders an aesthetic glowing hand skeleton on the frame."""
        if not landmarks:
            return frame_bgr

        # Draw bones
        for start_idx, end_idx in self.CONNECTIONS:
            pt1 = (landmarks[start_idx][0], landmarks[start_idx][1])
            pt2 = (landmarks[end_idx][0], landmarks[end_idx][1])
            cv2.line(frame_bgr, pt1, pt2, draw_color, 2, cv2.LINE_AA)

        # Draw joints
        for i, pt in enumerate(landmarks):
            radius = 5 if i in (4, 8, 12, 16, 20) else 3
            pt_xy = (pt[0], pt[1])
            cv2.circle(frame_bgr, pt_xy, radius + 1, (20, 20, 20), -1, cv2.LINE_AA)
            cv2.circle(frame_bgr, pt_xy, radius, joint_color, -1, cv2.LINE_AA)

        return frame_bgr
