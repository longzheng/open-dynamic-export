---
# https://vitepress.dev/reference/default-theme-home-page
layout: home

hero:
    name: 'Open Dynamic Export'
    tagline: Open-source solar export control that runs on your local network
    actions:
        - theme: brand
          text: User guide
          link: /guide/
        - theme: alt
          text: Source code
          link: https://github.com/longzheng/open-dynamic-export
    image:
        src: /logo.svg
        alt: Open Dynamic Export

features:
    - title: Fixed and zero export
      details: Adjust solar generation as site demand changes. Monitor your meter and inverters in the local dashboard.
      link: /configuration/inverter-control
    - title: Dynamic connections
      details: Direct distributor support for self-hosted ODE is limited. Check CSIP-AUS eligibility and existing Queensland connections.
      link: /csip-aus/
    - title: Amber and MQTT
      details: Limit export when Amber charges for feed-in or supply your own limits over MQTT.
      link: /configuration/setpoints
---

<div class="img-dashboard">

![Dashboard UI](/dashboard.png)

</div>

<style>
:root {
  --vp-home-hero-name-color: transparent !important;
  --vp-home-hero-name-background: -webkit-linear-gradient(120deg, #42F35D 30%, #10D9DC) !important;

  --vp-home-hero-image-background-image: linear-gradient(-45deg, #42F35D33 50%, #10D9DC33 50%) !important;
  --vp-home-hero-image-filter: blur(56px) !important;
}

.VPImage.image-src {
  width: 100%;
}

.img-dashboard {
    img {
      max-width: min(600px, 100%);
      margin: 3em auto;
    }
  }

</style>
