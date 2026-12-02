package com.karthikdocs.config;

import java.time.Duration;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.CacheControl;
import org.springframework.web.servlet.config.annotation.ResourceHandlerRegistry;
import org.springframework.web.servlet.config.annotation.ViewControllerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * Serves the built editor (Vite's dist/) from the same origin as the API, so
 * the refresh cookie is first-party and no CORS is needed. Hash routes
 * (#/doc/…) mean every page is just "/".
 *
 * Cache: files under /assets have content hashes in their names, so they're
 * cached for a year; everything else (index.html) is revalidated each time,
 * so a new release is picked up on the next load.
 */
@Configuration
public class StaticWebConfig implements WebMvcConfigurer {

  private final String location;

  public StaticWebConfig(@Value("${spring.web.resources.static-locations:classpath:/static/}") String location) {
    this.location = location.endsWith("/") ? location : location + "/";
  }

  @Override
  public void addResourceHandlers(ResourceHandlerRegistry registry) {
    registry.addResourceHandler("/assets/**")
        .addResourceLocations(location + "assets/")
        .setCacheControl(CacheControl.maxAge(Duration.ofDays(365)).cachePublic().immutable());
    registry.addResourceHandler("/*.ico", "/*.png", "/*.svg", "/*.webmanifest", "/*.txt", "/index.html", "/layout.html")
        .addResourceLocations(location)
        .setCacheControl(CacheControl.noCache());
  }

  @Override
  public void addViewControllers(ViewControllerRegistry registry) {
    registry.addViewController("/").setViewName("forward:/index.html");
  }
}
