# ADR 0002: Direct-Path Acoustic Scene Adapter

Status: Accepted
Date: 2026-11-30

Hosts provide world-space bounding boxes or physics raycast thickness samples.
The package performs bounded direct-path estimation independently of any renderer.
Listener-relative stereo pan is computed from the host's right-axis vector.
Disablement preserves distance/panning while removing obstacle attenuation.
Time-based exponential smoothing prevents frame-rate-dependent transitions.
Reflections, diffraction and convolution room effects remain future extensions.
