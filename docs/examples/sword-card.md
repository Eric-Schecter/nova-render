# Animated sword knight

<script setup>
import SwordCard from '../.vitepress/theme/SwordCard.vue'
</script>

<ClientOnly><SwordCard /></ClientOnly>

The default comparison adds drifting blue motes behind the knight and windblown gold embers in front. Both animated cards use the same pose and timing. In Awakened, the stag’s antlers light up, a gold pulse runs up the blade, and sparks burst from the tip. Switch to Still / Restrained to isolate the original animation.

The forearm pivots at the elbow. The gloved hand and sword rotate together at the wrist. Each ember starts at the blade tip's position at emission and then drifts independently.
