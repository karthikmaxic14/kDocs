package com.karthikdocs.config;

import java.util.List;

import org.springframework.beans.factory.config.BeanFactoryPostProcessor;
import org.springframework.beans.factory.config.ConfigurableListableBeanFactory;
import org.springframework.context.EnvironmentAware;
import org.springframework.context.annotation.Profile;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;

/**
 * Production must be configured from the environment. Checked before any bean
 * is created, so a missing setting stops the start with one clear sentence
 * naming it, instead of a database driver's stack trace.
 */
@Component
@Profile("prod")
public class ProductionSettingsCheck implements BeanFactoryPostProcessor, EnvironmentAware {

  static final List<String> REQUIRED = List.of("DB_URL", "DB_USERNAME", "DB_PASSWORD", "APP_JWT_SECRET");

  private Environment env;

  @Override
  public void setEnvironment(Environment environment) {
    this.env = environment;
  }

  @Override
  public void postProcessBeanFactory(ConfigurableListableBeanFactory beanFactory) {
    List<String> missing = REQUIRED.stream().filter(k -> !StringUtils.hasText(env.getProperty(k))).toList();
    if (!missing.isEmpty()) {
      throw new IllegalStateException("Missing required production settings: " + String.join(", ", missing)
          + ". Set them as environment variables (see docs/DEPLOYMENT.md).");
    }
  }
}
